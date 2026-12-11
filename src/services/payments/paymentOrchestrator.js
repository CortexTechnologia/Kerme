'use strict';

const crypto = require('crypto');
const { env } = require('../../config/env');
const { AppError } = require('../../lib/errors');
const { extractPublicToken } = require('../ledgerService');
const {
  digitsOnly,
  isValidCnpj,
  isValidCpf,
  lookupCnpj,
  lookupCep,
} = require('../documentLookupService');
const {
  MIN_CREDIT_CARD_RECHARGE_CENTS,
  calculateCheckoutBreakdown,
} = require('./feeCalculator');
const { WooviPixProvider } = require('./WooviPixProvider');
const { AsaasCardProvider } = require('./AsaasCardProvider');
const { MockGatewayProvider } = require('./MockGatewayProvider');

function getProviders({
  mockMode = env.GATEWAY_MOCK_MODE,
  fetchImpl = global.fetch,
  wooviProvider,
  asaasProvider,
  mockProvider,
} = {}) {
  return {
    mockMode,
    woovi: wooviProvider || new WooviPixProvider({ fetchImpl }),
    asaas: asaasProvider || new AsaasCardProvider({ fetchImpl }),
    mock: mockProvider || new MockGatewayProvider(),
  };
}

/**
 * Onboarding financeiro zero-fricção (1 etapa: CNPJ + Chave Pix ou CPF + CEP):
 * Hidrata dados cadastrais via BrasilAPI/ViaCEP e provisiona Woovi + Asaas em paralelo e de forma idempotente.
 */
async function onboardOrganizationReceivers(
  prisma,
  organizationId,
  payload,
  options = {}
) {
  const org = await prisma.organization.findUnique({
    where: { id: organizationId },
  });
  if (!org) {
    throw new AppError('Organização não encontrada.', 404, 'ORGANIZATION_NOT_FOUND');
  }

  const cleanDoc = digitsOnly(payload.document || org.document);
  const isCnpj = cleanDoc.length === 14;
  const isCpf = cleanDoc.length === 11;

  if (isCnpj && !isValidCnpj(cleanDoc)) {
    throw new AppError('CNPJ inválido. Verifique os 14 dígitos informados.', 400, 'INVALID_CNPJ');
  }
  if (isCpf && !isValidCpf(cleanDoc)) {
    throw new AppError('CPF inválido. Verifique os 11 dígitos informados.', 400, 'INVALID_CPF');
  }
  if (!isCnpj && !isCpf) {
    throw new AppError('Informe um CNPJ (14 dígitos) ou CPF (11 dígitos) válido.', 400, 'INVALID_DOCUMENT');
  }

  // Proteção contra redirecionamento/sobrescrita não autorizada de recebedor pós-onboarding
  const alreadyOnboarded = Boolean(
    org.onboardingCompletedAt || org.wooviSubaccountId || org.wooviPixKey || org.asaasWalletId
  );
  if (alreadyOnboarded && options.callerRole && options.callerRole !== 'SUPER_ADMIN') {
    const existingDoc = digitsOnly(org.document);
    const pixChanged =
      org.wooviPixKey &&
      String(payload.wooviPixKey || '').trim() !== String(org.wooviPixKey).trim();
    const docChanged = existingDoc && cleanDoc !== existingDoc;
    if (pixChanged || docChanged) {
      throw new AppError(
        'Recebedor financeiro já está ativo. Para alterar a Chave Pix ou CNPJ/CPF de repasse, solicite ao administrador SUPER_ADMIN da Cortex Technologia.',
        403,
        'PAYOUT_RECEIVER_LOCKED'
      );
    }
  }

  let hydrated = {
    name: payload.name || '',
    postalCode: digitsOnly(payload.postalCode || ''),
    address: payload.address || '',
    addressNumber: payload.addressNumber || '',
    province: payload.province || '',
    phone: digitsOnly(payload.phone || ''),
    email: payload.email || options.adminEmail || org.email || '',
  };

  // Hidratação automática via BrasilAPI (CNPJ) ou ViaCEP (CPF) quando campos não vierem preenchidos
  if (isCnpj && (!hydrated.name || !hydrated.postalCode || !hydrated.address)) {
    const cnpjInfo = await lookupCnpj(cleanDoc, {
      fetchImpl: options.lookupFetchImpl || options.fetchImpl || global.fetch,
    });
    hydrated = {
      name: hydrated.name || cnpjInfo.razaoSocial || org.name,
      postalCode: hydrated.postalCode || cnpjInfo.postalCode || '01001000',
      address: hydrated.address || cnpjInfo.address || 'Endereço Comercial',
      addressNumber: hydrated.addressNumber || cnpjInfo.addressNumber || 'S/N',
      province: hydrated.province || cnpjInfo.province || 'Centro',
      phone: hydrated.phone || cnpjInfo.phone || '11999999999',
      email: options.adminEmail || hydrated.email || cnpjInfo.email || org.email || 'financeiro@cortexkerme.com.br',
    };
  } else if (isCpf) {
    if (!hydrated.name) {
      throw new AppError('Informe o Nome Completo do titular do CPF.', 400, 'NAME_REQUIRED');
    }
    if (!hydrated.postalCode || hydrated.postalCode.length !== 8) {
      throw new AppError('Informe um CEP válido (8 dígitos) para cadastro com CPF.', 400, 'CEP_REQUIRED');
    }
    if (!hydrated.addressNumber) {
      throw new AppError('Informe o número do endereço.', 400, 'ADDRESS_NUMBER_REQUIRED');
    }
    if (!hydrated.address || !hydrated.province) {
      const cepInfo = await lookupCep(hydrated.postalCode, {
        fetchImpl: options.lookupFetchImpl || options.fetchImpl || global.fetch,
      });
      hydrated.address = hydrated.address || cepInfo.address || 'Rua Principal';
      hydrated.province = hydrated.province || cepInfo.province || 'Centro';
    }
    hydrated.phone = hydrated.phone || '11999999999';
    hydrated.email = options.adminEmail || hydrated.email || org.email || 'financeiro@cortexkerme.com.br';
  } else {
    hydrated.name = hydrated.name || org.name;
    hydrated.addressNumber = hydrated.addressNumber || 'S/N';
    hydrated.province = hydrated.province || 'Centro';
    hydrated.phone = hydrated.phone || '11999999999';
    hydrated.email = options.adminEmail || hydrated.email || org.email || 'financeiro@cortexkerme.com.br';
  }

  const providers = getProviders(options);
  const orgData = {
    organizationId: org.id,
    name: hydrated.name,
    document: cleanDoc,
    email: hydrated.email,
    phone: hydrated.phone,
    address: hydrated.address,
    addressNumber: hydrated.addressNumber,
    province: hydrated.province,
    postalCode: hydrated.postalCode,
    wooviPixKey: payload.wooviPixKey,
    wooviPixKeyType: payload.wooviPixKeyType || (isCnpj ? 'CNPJ' : 'CPF'),
    bankCode: payload.bankCode || null,
    bankAgency: payload.bankAgency || null,
    bankAccount: payload.bankAccount || null,
    bankAccountDigit: payload.bankAccountDigit || null,
    bankAccountType: payload.bankAccountType || null,
  };

  let wooviResult;
  let asaasResult;
  let reusedWoovi = false;
  let reusedAsaas = false;

  const canReuseWoovi =
    Boolean(org.wooviSubaccountId) && org.wooviPixKey === orgData.wooviPixKey;
  const canReuseAsaas = Boolean(
    org.asaasWalletId && org.asaasSubaccountApiKeyEncrypted
  );

  if (providers.mockMode) {
    const mockSub = await providers.mock.createSubaccount(orgData);
    wooviResult = canReuseWoovi
      ? {
          wooviSubaccountId: org.wooviSubaccountId,
          wooviPixKey: org.wooviPixKey,
          wooviPixKeyType: org.wooviPixKeyType || orgData.wooviPixKeyType,
        }
      : {
          wooviSubaccountId: mockSub.wooviSubaccountId,
          wooviPixKey: mockSub.wooviPixKey,
          wooviPixKeyType: mockSub.wooviPixKeyType,
        };
    asaasResult = canReuseAsaas
      ? {
          asaasAccountId: org.asaasAccountId,
          asaasWalletId: org.asaasWalletId,
          asaasSubaccountApiKeyEncrypted: org.asaasSubaccountApiKeyEncrypted,
        }
      : {
          asaasAccountId: mockSub.asaasAccountId,
          asaasWalletId: mockSub.asaasWalletId,
          asaasSubaccountApiKeyEncrypted: mockSub.asaasSubaccountApiKeyEncrypted,
        };
    reusedWoovi = canReuseWoovi;
    reusedAsaas = canReuseAsaas;
  } else {
    // Provisionamento em paralelo (Woovi Pix + Subconta Asaas) com idempotência individual
    const wooviTask = canReuseWoovi
      ? Promise.resolve({
          wooviSubaccountId: org.wooviSubaccountId,
          wooviPixKey: org.wooviPixKey,
          wooviPixKeyType: org.wooviPixKeyType || orgData.wooviPixKeyType,
        })
      : providers.woovi.createSubaccount(orgData);

    const asaasTask = canReuseAsaas
      ? Promise.resolve({
          asaasAccountId: org.asaasAccountId,
          asaasWalletId: org.asaasWalletId,
          asaasSubaccountApiKeyEncrypted: org.asaasSubaccountApiKeyEncrypted,
        })
      : providers.asaas.createSubaccount(orgData);

    [wooviResult, asaasResult] = await Promise.all([wooviTask, asaasTask]);
    reusedWoovi = canReuseWoovi;
    reusedAsaas = canReuseAsaas;
  }

  const updatedOrg = await prisma.organization.update({
    where: { id: org.id },
    data: {
      name: orgData.name,
      document: orgData.document,
      email: orgData.email,
      phone: orgData.phone,
      address: orgData.address,
      addressNumber: orgData.addressNumber,
      province: orgData.province,
      postalCode: orgData.postalCode,
      bankCode: orgData.bankCode,
      bankAgency: orgData.bankAgency,
      bankAccount: orgData.bankAccount,
      bankAccountDigit: orgData.bankAccountDigit,
      bankAccountType: orgData.bankAccountType,
      wooviSubaccountId: wooviResult.wooviSubaccountId,
      wooviPixKey: wooviResult.wooviPixKey,
      wooviPixKeyType: wooviResult.wooviPixKeyType,
      asaasAccountId: asaasResult.asaasAccountId,
      asaasWalletId: asaasResult.asaasWalletId,
      asaasSubaccountApiKeyEncrypted: asaasResult.asaasSubaccountApiKeyEncrypted,
      onboardingCompletedAt: new Date(),
    },
  });

  return {
    organization: {
      id: updatedOrg.id,
      name: updatedOrg.name,
      document: updatedOrg.document,
      email: updatedOrg.email,
      phone: updatedOrg.phone,
      address: updatedOrg.address,
      addressNumber: updatedOrg.addressNumber,
      province: updatedOrg.province,
      postalCode: updatedOrg.postalCode,
      wooviSubaccountId: updatedOrg.wooviSubaccountId,
      wooviPixKey: updatedOrg.wooviPixKey,
      wooviPixKeyType: updatedOrg.wooviPixKeyType,
      wooviActive: Boolean(updatedOrg.wooviSubaccountId || updatedOrg.wooviPixKey),
      asaasWalletId: updatedOrg.asaasWalletId,
      asaasActive: Boolean(updatedOrg.asaasWalletId),
      asaasKeyEncrypted: Boolean(updatedOrg.asaasSubaccountApiKeyEncrypted),
      onboardingCompletedAt: updatedOrg.onboardingCompletedAt,
    },
    idempotency: {
      reusedWoovi,
      reusedAsaas,
    },
    mockMode: providers.mockMode,
  };
}

/**
 * Cotação transparente de checkout (Crédito no Cartão + Taxa de Conveniência = Total a Pagar).
 */
async function quoteOnlineRecharge(
  prisma,
  { publicToken: rawPublicToken, creditAmountCents, paymentMethod = 'PIX' }
) {
  const publicToken = extractPublicToken(rawPublicToken);
  const card = await prisma.card.findUnique({
    where: { publicToken },
    include: { event: true },
  });

  if (!card) {
    throw new AppError('Cartão não encontrado.', 404, 'CARD_NOT_FOUND');
  }

  if (creditAmountCents < card.event.minRechargeCents) {
    const minReais = (card.event.minRechargeCents / 100).toFixed(2).replace('.', ',');
    throw new AppError(
      `O valor mínimo de recarga para este evento é R$ ${minReais}.`,
      400,
      'BELOW_MIN_RECHARGE',
      { minRechargeCents: card.event.minRechargeCents }
    );
  }

  return calculateCheckoutBreakdown({
    creditAmountCents,
    paymentMethod,
    onlineFeePercent: card.event.onlineFeePercent,
  });
}

/**
 * Cria intenção de pagamento online (Pix via Woovi ou Cartão tokenizado via Asaas)
 * com Gross-Up da Taxa de Conveniência e Split automático.
 */
async function createOnlineRechargeIntent(
  prisma,
  {
    publicToken: rawPublicToken,
    creditAmountCents,
    paymentMethod = 'PIX',
    creditCardToken,
    remoteIp,
    idempotencyKey,
    ...providerOptions
  }
) {
  if (!idempotencyKey || typeof idempotencyKey !== 'string') {
    throw new AppError('idempotencyKey é obrigatório.', 400, 'IDEMPOTENCY_KEY_REQUIRED');
  }

  const publicToken = extractPublicToken(rawPublicToken);
  const card = await prisma.card.findUnique({
    where: { publicToken },
    include: {
      event: {
        include: { organization: true },
      },
    },
  });

  if (!card) {
    throw new AppError('Cartão não encontrado.', 404, 'CARD_NOT_FOUND');
  }

  // Verifica idempotência APÓS localizar o cartão, impedindo vazamento cross-card/cross-tenant
  const existing = await prisma.paymentIntent.findUnique({
    where: { idempotencyKey },
  });
  if (existing) {
    if (existing.cardId !== card.id) {
      throw new AppError(
        'Chave de idempotência já utilizada por outro cartão ou operação.',
        409,
        'IDEMPOTENCY_KEY_CONFLICT'
      );
    }
    return {
      paymentIntent: existing,
      idempotent: true,
      mockMode: Boolean(providerOptions.mockMode ?? env.GATEWAY_MOCK_MODE),
    };
  }
  if (card.status !== 'ACTIVE') {
    throw new AppError(
      'Este cartão está bloqueado ou encerrado e não pode receber recargas.',
      409,
      'CARD_NOT_ACTIVE'
    );
  }
  if (card.event.status !== 'ACTIVE') {
    throw new AppError(
      card.event.status === 'CLOSED'
        ? 'Este evento já foi encerrado e não aceita novas recargas.'
        : 'Este evento ainda não está ativo para recargas online.',
      409,
      'EVENT_NOT_ACTIVE'
    );
  }

  if (!Number.isInteger(creditAmountCents) || creditAmountCents < card.event.minRechargeCents) {
    const minReais = (card.event.minRechargeCents / 100).toFixed(2).replace('.', ',');
    throw new AppError(
      `O valor mínimo para recarga é R$ ${minReais}.`,
      400,
      'BELOW_MIN_RECHARGE',
      { minRechargeCents: card.event.minRechargeCents }
    );
  }

  if (creditAmountCents > 200000) {
    throw new AppError(
      'Valor máximo por recarga online é de R$ 2.000,00.',
      400,
      'ABOVE_MAX_RECHARGE'
    );
  }

  // Calcula Gross-Up da Taxa de Conveniência e trava de R$ 25,00 no Cartão de Crédito
  const breakdown = calculateCheckoutBreakdown({
    creditAmountCents,
    paymentMethod,
    onlineFeePercent: card.event.onlineFeePercent,
  });

  const providers = getProviders(providerOptions);
  const gateway = providers.mockMode
    ? 'MOCK'
    : paymentMethod === 'PIX'
      ? 'WOOVI'
      : 'ASAAS';

  const expiresAt = new Date(Date.now() + 30 * 60 * 1000);

  let intent;
  try {
    intent = await prisma.paymentIntent.create({
      data: {
        eventId: card.eventId,
        cardId: card.id,
        paymentMethod,
        gateway,
        creditAmountCents: breakdown.creditAmountCents,
        convenienceFeeCents: breakdown.convenienceFeeCents,
        chargedTotalCents: breakdown.chargedTotalCents,
        cortexFeeCents: breakdown.cortexFeeCents,
        organizerNetCents: breakdown.organizerNetCents,
        // Campos legados mantidos em sincronia para compatibilidade
        amountCents: breakdown.creditAmountCents,
        applicationFeeCents: breakdown.cortexFeeCents,
        status: 'PENDING',
        idempotencyKey,
        expiresAt,
      },
    });
  } catch (err) {
    if (err && err.code === 'P2002') {
      const concurrent = await prisma.paymentIntent.findUnique({
        where: { idempotencyKey },
      });
      if (concurrent) {
        return { paymentIntent: concurrent, idempotent: true, mockMode: providers.mockMode };
      }
    }
    throw err;
  }

  let chargeResult;
  try {
    const adapter = providers.mockMode
      ? providers.mock
      : paymentMethod === 'PIX'
        ? providers.woovi
        : providers.asaas;

    chargeResult = await adapter.createCharge({
      intent,
      card,
      event: card.event,
      organization: card.event.organization,
      paymentMethod,
      creditCardToken,
      remoteIp,
    });
  } catch (gatewayErr) {
    await prisma.paymentIntent.update({
      where: { id: intent.id },
      data: { status: 'REJECTED' },
    });
    throw gatewayErr;
  }

  const updatedIntent = await prisma.paymentIntent.update({
    where: { id: intent.id },
    data: {
      gatewayPaymentId: chargeResult.gatewayPaymentId,
      qrCode: chargeResult.qrCode || null,
      qrCodeBase64: chargeResult.qrCodeBase64 || null,
    },
  });

  // Se o cartão de crédito no Asaas já retornou CONFIRMED sincronamente, credita atomicamente
  if (chargeResult.status === 'APPROVED') {
    const approval = await approveOnlinePaymentAtomically(
      prisma,
      updatedIntent.id,
      chargeResult.gatewayPaymentId
    );
    return {
      paymentIntent: approval.paymentIntent || updatedIntent,
      approvedImmediately: true,
      cardBalanceCents: approval.card?.balanceCents,
      idempotent: false,
      mockMode: providers.mockMode,
    };
  }

  return {
    paymentIntent: updatedIntent,
    approvedImmediately: false,
    idempotent: false,
    mockMode: providers.mockMode,
  };
}

/**
 * Aprova atomicamente um PaymentIntent e credita ESTRITAMENTE `creditAmountCents`
 * no saldo do cartão QR Code (nunca a taxa de conveniência), com idempotência total.
 */
async function approveOnlinePaymentAtomically(prisma, paymentIntentId, gatewayPaymentId) {
  const intent = await prisma.paymentIntent.findUnique({
    where: { id: paymentIntentId },
  });

  if (!intent) {
    throw new AppError('Intenção de pagamento não encontrada.', 404, 'PAYMENT_INTENT_NOT_FOUND');
  }

  const txIdempotencyKey = `online-pay:${intent.id}`;

  if (intent.status === 'APPROVED') {
    const existingTx = await prisma.transaction.findUnique({
      where: { idempotencyKey: txIdempotencyKey },
      include: { card: true },
    });
    return {
      approved: true,
      idempotent: true,
      paymentIntent: intent,
      transaction: existingTx,
      card: existingTx?.card || null,
    };
  }

  const creditToCardCents = intent.creditAmountCents || intent.amountCents;
  const txType =
    intent.paymentMethod === 'CREDIT_CARD' ? 'CREDIT_ONLINE_CARD' : 'CREDIT_PIX';

  try {
    return await prisma.$transaction(async (tx) => {
      // Bloqueia crédito se o evento já tiver sido encerrado (evita race condition com RESIDUAL_DONATION)
      const eventRecord = await tx.event.findUnique({
        where: { id: intent.eventId },
        select: { id: true, status: true },
      });
      if (!eventRecord || eventRecord.status !== 'ACTIVE') {
        throw new AppError(
          'Evento encerrado ou inativo. Pagamento atrasado não pode ser creditado no cartão.',
          409,
          'EVENT_NOT_ACTIVE'
        );
      }

      // Trava atômica no PaymentIntent: apenas 1 execução transiciona PENDING -> APPROVED
      const locked = await tx.paymentIntent.updateMany({
        where: {
          id: intent.id,
          status: 'PENDING',
        },
        data: {
          status: 'APPROVED',
          paidAt: new Date(),
          ...(gatewayPaymentId ? { gatewayPaymentId: String(gatewayPaymentId) } : {}),
        },
      });

      if (locked.count !== 1) {
        const latestIntent = await tx.paymentIntent.findUnique({
          where: { id: intent.id },
        });
        if (latestIntent?.status === 'APPROVED') {
          const existingTx = await tx.transaction.findUnique({
            where: { idempotencyKey: txIdempotencyKey },
            include: { card: true },
          });
          return {
            approved: true,
            idempotent: true,
            paymentIntent: latestIntent,
            transaction: existingTx,
            card: existingTx?.card || null,
          };
        }
        throw new AppError(
          `Intenção de pagamento não está pendente (status: ${latestIntent?.status}).`,
          409,
          'PAYMENT_INTENT_NOT_PENDING'
        );
      }

      // Credita EXCLUSIVAMENTE creditAmountCents no saldo do cartão QR Code
      const cardUpdated = await tx.card.updateMany({
        where: {
          id: intent.cardId,
          eventId: intent.eventId,
          status: 'ACTIVE',
        },
        data: {
          balanceCents: { increment: creditToCardCents },
        },
      });

      if (cardUpdated.count !== 1) {
        throw new AppError(
          'Cartão bloqueado ou encerrado durante a compensação do pagamento.',
          409,
          'CARD_NOT_ACTIVE'
        );
      }

      const freshCard = await tx.card.findUnique({
        where: { id: intent.cardId },
      });

      const transaction = await tx.transaction.create({
        data: {
          eventId: intent.eventId,
          cardId: intent.cardId,
          type: txType,
          amountCents: creditToCardCents,
          balanceAfterCents: freshCard.balanceCents,
          paymentIntentId: intent.id,
          idempotencyKey: txIdempotencyKey,
        },
      });

      const updatedIntent = await tx.paymentIntent.findUnique({
        where: { id: intent.id },
      });

      return {
        approved: true,
        idempotent: false,
        paymentIntent: updatedIntent,
        transaction,
        card: freshCard,
      };
    });
  } catch (err) {
    if (err && err.code === 'P2002') {
      const existingTx = await prisma.transaction.findUnique({
        where: { idempotencyKey: txIdempotencyKey },
        include: { card: true },
      });
      if (existingTx) {
        return {
          approved: true,
          idempotent: true,
          transaction: existingTx,
          card: existingTx.card,
        };
      }
    }
    throw err;
  }
}

/**
 * Processa webhooks seguros (/api/webhooks/woovi e /api/webhooks/asaas):
 * 1) Valida assinatura/token com timingSafeEqual
 * 2) Consulta status oficial na API do gateway
 * 3) Valida valor pago >= chargedTotalCents
 * 4) Credita creditAmountCents no cartão QR de forma atômica e idempotente
 */
async function handleGatewayWebhook(
  prisma,
  gatewayTarget,
  { headers = {}, rawBody = '', body = {}, ...providerOptions }
) {
  const providers = getProviders(providerOptions);
  const adapter = providers.mockMode
    ? providers.mock
    : gatewayTarget === 'ASAAS'
      ? providers.asaas
      : providers.woovi;

  const parsed = providers.mockMode
    ? adapter.verifyAndParseWebhook(headers, rawBody, body, gatewayTarget)
    : adapter.verifyAndParseWebhook(headers, rawBody, body);

  if (!parsed.isPaymentEvent || !parsed.gatewayPaymentId) {
    return { received: true, ignored: true };
  }

  let intent = await prisma.paymentIntent.findUnique({
    where: { gatewayPaymentId: parsed.gatewayPaymentId },
  });

  if (!intent && parsed.externalReference) {
    intent = await prisma.paymentIntent.findUnique({
      where: { id: parsed.externalReference },
    });
  }

  if (!intent) {
    return { received: true, ignored: true, reason: 'PAYMENT_INTENT_NOT_FOUND' };
  }

  if (intent.status === 'APPROVED') {
    return {
      received: true,
      approved: true,
      idempotent: true,
      paymentIntentId: intent.id,
    };
  }

  // Consulta o status oficial na API do gateway antes de creditar
  const officialStatus = await adapter.fetchPaymentStatus(parsed.gatewayPaymentId);

  if (
    officialStatus.externalReference &&
    String(officialStatus.externalReference) !== intent.id
  ) {
    throw new AppError(
      'Divergência de externalReference no pagamento confirmado pelo gateway.',
      422,
      'GATEWAY_EXTERNAL_REFERENCE_MISMATCH'
    );
  }

  const effectivePaidCents =
    officialStatus.paidValueCents !== null && officialStatus.paidValueCents !== undefined
      ? officialStatus.paidValueCents
      : parsed.paidValueCents;

  if (
    effectivePaidCents !== null &&
    effectivePaidCents !== undefined &&
    (!Number.isFinite(effectivePaidCents) || effectivePaidCents < intent.chargedTotalCents)
  ) {
    throw new AppError(
      'Valor confirmado pelo gateway é inferior ao total cobrado (chargedTotalCents).',
      422,
      'GATEWAY_AMOUNT_MISMATCH'
    );
  }

  if (officialStatus.approved) {
    const approval = await approveOnlinePaymentAtomically(
      prisma,
      intent.id,
      parsed.gatewayPaymentId
    );
    return {
      received: true,
      approved: true,
      idempotent: approval.idempotent,
      paymentIntentId: intent.id,
      creditedCents: intent.creditAmountCents,
    };
  }

  if (officialStatus.rejected) {
    await prisma.paymentIntent.updateMany({
      where: { id: intent.id, status: 'PENDING' },
      data: { status: 'REJECTED' },
    });
  }

  return {
    received: true,
    approved: false,
    rawStatus: officialStatus.rawStatus,
    paymentIntentId: intent.id,
  };
}

/**
 * Helper para gerar assinatura HMAC Woovi (usado em testes e no simulador Sandbox).
 */
function signWooviWebhookPayload(rawPayload, secret = env.WOOVI_WEBHOOK_SECRET) {
  const buf = Buffer.isBuffer(rawPayload)
    ? rawPayload
    : Buffer.from(
        typeof rawPayload === 'string' ? rawPayload : JSON.stringify(rawPayload),
        'utf8'
      );
  return crypto.createHmac('sha256', secret).update(buf).digest('hex');
}

module.exports = {
  MIN_CREDIT_CARD_RECHARGE_CENTS,
  onboardOrganizationReceivers,
  quoteOnlineRecharge,
  createOnlineRechargeIntent,
  approveOnlinePaymentAtomically,
  handleGatewayWebhook,
  signWooviWebhookPayload,
};
