'use strict';

const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const QRCode = require('qrcode');
const { env } = require('../config/env');
const { AppError } = require('../lib/errors');
const {
  encryptToken,
  decryptToken,
  verifyMercadoPagoSignature,
} = require('../lib/crypto');
const { calculateFeeCents, extractPublicToken } = require('./ledgerService');

const TOKEN_REFRESH_MARGIN_MS = 10 * 60 * 1000; // Renova 10 minutos antes de expirar

function createOAuthStateToken({ organizationId, userId }) {
  return jwt.sign(
    {
      purpose: 'mp_oauth_state',
      organizationId,
      userId,
      nonce: crypto.randomBytes(8).toString('hex'),
    },
    env.JWT_SECRET,
    { expiresIn: '15m' }
  );
}

function verifyOAuthStateToken(stateToken) {
  try {
    const decoded = jwt.verify(stateToken, env.JWT_SECRET);
    if (!decoded || decoded.purpose !== 'mp_oauth_state' || !decoded.organizationId) {
      throw new Error('Invalid state');
    }
    return decoded;
  } catch (_err) {
    throw new AppError('Parâmetro state do OAuth inválido ou expirado.', 400, 'INVALID_OAUTH_STATE');
  }
}

/**
 * Gera URL de autorização OAuth do Mercado Pago para conectar a conta da instituição.
 */
function buildOAuthAuthorizationUrl({
  organizationId,
  userId,
  mockMode = env.MP_MOCK_MODE,
}) {
  const state = createOAuthStateToken({ organizationId, userId });

  if (mockMode) {
    const callbackUrl = new URL(`${env.BACKEND_PUBLIC_URL}/api/mp/oauth/callback`);
    callbackUrl.searchParams.set('code', `mock_oauth_code_${Date.now()}`);
    callbackUrl.searchParams.set('state', state);
    return { authorizationUrl: callbackUrl.toString(), state, mockMode: true };
  }

  if (!env.MP_CLIENT_ID || !env.MP_REDIRECT_URI) {
    throw new AppError(
      'Credenciais MP_CLIENT_ID / MP_REDIRECT_URI não configuradas no servidor.',
      500,
      'MP_CONFIG_MISSING'
    );
  }

  const authUrl = new URL(`${env.MP_AUTH_BASE_URL}/authorization`);
  authUrl.searchParams.set('client_id', env.MP_CLIENT_ID);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('platform_id', 'mp');
  authUrl.searchParams.set('state', state);
  authUrl.searchParams.set('redirect_uri', env.MP_REDIRECT_URI);

  return { authorizationUrl: authUrl.toString(), state, mockMode: false };
}

/**
 * Processa o callback OAuth do Mercado Pago, troca o `code` por tokens
 * e grava criptografado com AES-256-GCM na Organização.
 */
async function handleOAuthCallback(
  prisma,
  { code, state, fetchImpl = global.fetch, mockMode = env.MP_MOCK_MODE }
) {
  if (!code || !state) {
    throw new AppError('Código de autorização ou state ausente.', 400, 'OAUTH_PARAMS_MISSING');
  }

  const { organizationId } = verifyOAuthStateToken(state);

  const org = await prisma.organization.findUnique({
    where: { id: organizationId },
  });

  if (!org) {
    throw new AppError('Organização não encontrada.', 404, 'ORGANIZATION_NOT_FOUND');
  }

  let tokenPayload;

  if (mockMode) {
    tokenPayload = {
      access_token: `APP_USR-MOCK-ACCESS-${organizationId}-${Date.now()}`,
      refresh_token: `TG-MOCK-REFRESH-${organizationId}-${Date.now()}`,
      user_id: `MOCK_MP_${organizationId.slice(0, 8).toUpperCase()}`,
      expires_in: 15552000, // 180 dias em segundos
    };
  } else {
    const response = await fetchImpl(`${env.MP_API_BASE_URL}/oauth/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        client_id: env.MP_CLIENT_ID,
        client_secret: env.MP_CLIENT_SECRET,
        grant_type: 'authorization_code',
        code,
        redirect_uri: env.MP_REDIRECT_URI,
      }),
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.access_token) {
      throw new AppError(
        data.message || 'Falha ao obter token OAuth junto ao Mercado Pago.',
        502,
        'MP_OAUTH_EXCHANGE_FAILED'
      );
    }
    tokenPayload = data;
  }

  const expiresInSec = Number(tokenPayload.expires_in || 15552000);
  const expiresAt = new Date(Date.now() + expiresInSec * 1000);

  const mpAccessTokenEnc = encryptToken(String(tokenPayload.access_token));
  const mpRefreshTokenEnc = tokenPayload.refresh_token
    ? encryptToken(String(tokenPayload.refresh_token))
    : null;

  const updatedOrg = await prisma.organization.update({
    where: { id: organizationId },
    data: {
      mpUserId: String(tokenPayload.user_id),
      mpAccessTokenEnc,
      mpRefreshTokenEnc,
      mpTokenExpiresAt: expiresAt,
    },
    select: {
      id: true,
      name: true,
      mpUserId: true,
      mpTokenExpiresAt: true,
    },
  });

  return updatedOrg;
}

/**
 * Obtém o access_token válido da Organização, renovando automaticamente via refresh_token
 * caso esteja expirado ou próximo de expirar (< 10 minutos).
 */
async function getValidOrganizationAccessToken(
  prisma,
  organizationId,
  { fetchImpl = global.fetch, mockMode = env.MP_MOCK_MODE } = {}
) {
  const org = await prisma.organization.findUnique({
    where: { id: organizationId },
  });

  if (!org) {
    throw new AppError('Organização não encontrada.', 404, 'ORGANIZATION_NOT_FOUND');
  }

  if (!org.mpAccessTokenEnc) {
    if (mockMode) {
      return `APP_USR-MOCK-DEFAULT-${organizationId}`;
    }
    throw new AppError(
      'Esta instituição ainda não conectou sua conta Mercado Pago para recebimento via Pix.',
      422,
      'MP_ACCOUNT_NOT_CONNECTED'
    );
  }

  const needsRefresh =
    org.mpTokenExpiresAt &&
    new Date(org.mpTokenExpiresAt).getTime() - Date.now() <= TOKEN_REFRESH_MARGIN_MS;

  if (!needsRefresh) {
    return decryptToken(org.mpAccessTokenEnc);
  }

  if (!org.mpRefreshTokenEnc) {
    throw new AppError(
      'Token Mercado Pago expirado e sem refresh_token disponível. Reconecte a conta OAuth.',
      422,
      'MP_TOKEN_EXPIRED'
    );
  }

  const refreshToken = decryptToken(org.mpRefreshTokenEnc);
  let refreshedData;

  if (mockMode && fetchImpl === global.fetch) {
    refreshedData = {
      access_token: `APP_USR-MOCK-REFRESHED-${organizationId}-${Date.now()}`,
      refresh_token: `TG-MOCK-REFRESHED-${organizationId}-${Date.now()}`,
      expires_in: 15552000,
    };
  } else {
    const response = await fetchImpl(`${env.MP_API_BASE_URL}/oauth/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        client_id: env.MP_CLIENT_ID,
        client_secret: env.MP_CLIENT_SECRET,
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      }),
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.access_token) {
      throw new AppError(
        'Não foi possível renovar automaticamente a credencial Mercado Pago da instituição.',
        502,
        'MP_OAUTH_REFRESH_FAILED'
      );
    }
    refreshedData = data;
  }

  const newAccessEnc = encryptToken(String(refreshedData.access_token));
  const newRefreshEnc = refreshedData.refresh_token
    ? encryptToken(String(refreshedData.refresh_token))
    : org.mpRefreshTokenEnc;
  const newExpiresAt = new Date(
    Date.now() + Number(refreshedData.expires_in || 15552000) * 1000
  );

  await prisma.organization.update({
    where: { id: organizationId },
    data: {
      mpAccessTokenEnc: newAccessEnc,
      mpRefreshTokenEnc: newRefreshEnc,
      mpTokenExpiresAt: newExpiresAt,
    },
  });

  return String(refreshedData.access_token);
}

/**
 * Cria cobrança Pix no Mercado Pago com Split automático (application_fee).
 */
async function createPixRechargeIntent(
  prisma,
  {
    publicToken: rawPublicToken,
    amountCents,
    payerEmail,
    idempotencyKey,
    fetchImpl = global.fetch,
    mockMode = env.MP_MOCK_MODE,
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
        include: {
          organization: true,
        },
      },
    },
  });

  if (!card) {
    throw new AppError('Cartão não encontrado.', 404, 'CARD_NOT_FOUND');
  }

  const existingIntent = await prisma.paymentIntent.findUnique({
    where: { idempotencyKey },
  });

  if (existingIntent) {
    if (existingIntent.cardId !== card.id) {
      throw new AppError(
        'Chave de idempotência já utilizada por outro cartão.',
        409,
        'IDEMPOTENCY_KEY_CONFLICT'
      );
    }
    return {
      paymentIntent: existingIntent,
      idempotent: true,
      mockMode,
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
        : 'Este evento ainda não está aberto para recargas online.',
      409,
      'EVENT_NOT_ACTIVE'
    );
  }

  if (!Number.isInteger(amountCents) || amountCents < card.event.minRechargeCents) {
    const minReais = (card.event.minRechargeCents / 100).toFixed(2).replace('.', ',');
    throw new AppError(
      `O valor mínimo para recarga via Pix é de R$ ${minReais}.`,
      400,
      'BELOW_MIN_RECHARGE',
      { minRechargeCents: card.event.minRechargeCents }
    );
  }

  if (amountCents > 200000) {
    throw new AppError(
      'Valor máximo por recarga Pix é de R$ 2.000,00.',
      400,
      'ABOVE_MAX_RECHARGE'
    );
  }

  const accessToken = await getValidOrganizationAccessToken(
    prisma,
    card.event.organizationId,
    { fetchImpl, mockMode }
  );

  const applicationFeeCents = calculateFeeCents(amountCents, card.event.onlineFeePercent);
  const expiresAt = new Date(Date.now() + 30 * 60 * 1000); // 30 min

  let intent;
  try {
    intent = await prisma.paymentIntent.create({
      data: {
        eventId: card.eventId,
        cardId: card.id,
        amountCents,
        applicationFeeCents,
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
        return { paymentIntent: concurrent, idempotent: true, mockMode };
      }
    }
    throw err;
  }

  if (mockMode && fetchImpl === global.fetch) {
    const mpPaymentId = `mock_mp_${intent.id.replace(/-/g, '').slice(0, 16)}`;
    const amountFormatted = (amountCents / 100).toFixed(2);
    const mockPixCopyPaste = `00020126580014br.gov.bcb.pix0136cortexkerme-mock-${intent.id.slice(0, 18)}520400005303986540${amountFormatted.length}${amountFormatted}5802BR5920CORTEXKERMEMOCKPIX6009SAOPAULO62070503***6304ABCD`;
    const dataUrl = await QRCode.toDataURL(mockPixCopyPaste, {
      margin: 1,
      width: 320,
    });
    const base64Clean = dataUrl.replace(/^data:image\/png;base64,/, '');

    const updatedIntent = await prisma.paymentIntent.update({
      where: { id: intent.id },
      data: {
        mpPaymentId,
        qrCode: mockPixCopyPaste,
        qrCodeBase64: base64Clean,
      },
    });

    return {
      paymentIntent: updatedIntent,
      idempotent: false,
      mockMode: true,
    };
  }

  const transactionAmount = Number((amountCents / 100).toFixed(2));
  const applicationFee = Number((applicationFeeCents / 100).toFixed(2));
  const safeShort = card.shortCode.toLowerCase().replace(/[^a-z0-9]/g, '');

  const mpPayload = {
    transaction_amount: transactionAmount,
    description: `Recarga ${card.event.name} (${card.shortCode})`,
    payment_method_id: 'pix',
    external_reference: intent.id,
    notification_url: `${env.BACKEND_PUBLIC_URL}/api/webhooks/mercadopago`,
    date_of_expiration: expiresAt.toISOString(),
    payer: {
      email: payerEmail || `cartao.${safeShort}@pagamentos.cortexkerme.com.br`,
      first_name: card.holderName || 'Participante',
    },
    ...(applicationFeeCents > 0 ? { application_fee: applicationFee } : {}),
  };

  const response = await fetchImpl(`${env.MP_API_BASE_URL}/v1/payments`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-Idempotency-Key': intent.id,
    },
    body: JSON.stringify(mpPayload),
  });

  const mpData = await response.json().catch(() => ({}));
  if (!response.ok || !mpData.id) {
    await prisma.paymentIntent.update({
      where: { id: intent.id },
      data: { status: 'REJECTED' },
    });
    throw new AppError(
      mpData.message || 'Erro ao gerar cobrança Pix no Mercado Pago.',
      502,
      'MP_PIX_CREATION_FAILED'
    );
  }

  const txData = mpData.point_of_interaction?.transaction_data || {};
  const updatedIntent = await prisma.paymentIntent.update({
    where: { id: intent.id },
    data: {
      mpPaymentId: String(mpData.id),
      qrCode: txData.qr_code || null,
      qrCodeBase64: txData.qr_code_base64 || null,
    },
  });

  return {
    paymentIntent: updatedIntent,
    idempotent: false,
    mockMode: false,
  };
}

/**
 * Aprova atomicamente um PaymentIntent e credita o cartão uma única vez.
 */
async function approvePaymentIntentAtomically(prisma, paymentIntentId, mpPaymentId) {
  const intent = await prisma.paymentIntent.findUnique({
    where: { id: paymentIntentId },
  });

  if (!intent) {
    throw new AppError('Intenção de pagamento não encontrada.', 404, 'PAYMENT_INTENT_NOT_FOUND');
  }

  if (intent.status === 'APPROVED') {
    const existingTx = await prisma.transaction.findUnique({
      where: { idempotencyKey: `mp-pix:${intent.id}` },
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

  try {
    return await prisma.$transaction(async (tx) => {
      const eventRecord = await tx.event.findUnique({
        where: { id: intent.eventId },
        select: { id: true, status: true },
      });
      if (!eventRecord || eventRecord.status !== 'ACTIVE') {
        throw new AppError(
          'Evento encerrado ou inativo. Pagamento atrasado não pode ser creditado.',
          409,
          'EVENT_NOT_ACTIVE'
        );
      }

      // Trava atômica no PaymentIntent: somente transiciona se ainda estiver PENDING
      const locked = await tx.paymentIntent.updateMany({
        where: {
          id: intent.id,
          status: 'PENDING',
        },
        data: {
          status: 'APPROVED',
          paidAt: new Date(),
          ...(mpPaymentId ? { mpPaymentId: String(mpPaymentId) } : {}),
        },
      });

      if (locked.count !== 1) {
        const latestIntent = await tx.paymentIntent.findUnique({
          where: { id: intent.id },
        });
        if (latestIntent?.status === 'APPROVED') {
          const existingTx = await tx.transaction.findUnique({
            where: { idempotencyKey: `mp-pix:${intent.id}` },
          });
          return {
            approved: true,
            idempotent: true,
            paymentIntent: latestIntent,
            transaction: existingTx,
          };
        }
        throw new AppError(
          `Intenção de pagamento não pode ser aprovada (status atual: ${latestIntent?.status}).`,
          409,
          'PAYMENT_INTENT_NOT_PENDING'
        );
      }

      const cardUpdated = await tx.card.updateMany({
        where: {
          id: intent.cardId,
          eventId: intent.eventId,
          status: 'ACTIVE',
        },
        data: {
          balanceCents: { increment: intent.amountCents },
        },
      });

      if (cardUpdated.count !== 1) {
        throw new AppError(
          'Cartão bloqueado ou encerrado no momento da compensação do Pix.',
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
          type: 'CREDIT_PIX',
          amountCents: intent.amountCents,
          balanceAfterCents: freshCard.balanceCents,
          paymentIntentId: intent.id,
          idempotencyKey: `mp-pix:${intent.id}`,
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
        where: { idempotencyKey: `mp-pix:${intent.id}` },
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
 * Processa Webhook POST /api/webhooks/mercadopago:
 * 1) Valida x-signature com crypto.timingSafeEqual
 * 2) Consulta GET /v1/payments/:id na API do Mercado Pago
 * 3) Credita apenas se status === 'approved' e uma única vez
 */
async function processMercadoPagoWebhook(
  prisma,
  {
    headers = {},
    query = {},
    body = {},
    fetchImpl = global.fetch,
    mockMode = env.MP_MOCK_MODE,
    webhookSecret = env.MP_WEBHOOK_SECRET,
  }
) {
  const dataId =
    body?.data?.id ??
    query?.['data.id'] ??
    query?.id ??
    body?.id ??
    null;

  const xSignature = headers['x-signature'] || headers['X-Signature'];
  const xRequestId = headers['x-request-id'] || headers['X-Request-Id'];

  const isSignatureValid = verifyMercadoPagoSignature({
    xSignature,
    xRequestId,
    dataId,
    secret: webhookSecret,
  });

  if (!isSignatureValid) {
    throw new AppError(
      'Assinatura x-signature do webhook Mercado Pago inválida.',
      401,
      'INVALID_WEBHOOK_SIGNATURE'
    );
  }

  const topic = String(body?.type || body?.topic || query?.type || query?.topic || 'payment').toLowerCase();
  if (!topic.includes('payment') || !dataId) {
    return { received: true, ignored: true };
  }

  const mpPaymentIdStr = String(dataId);

  let intent = await prisma.paymentIntent.findUnique({
    where: { mpPaymentId: mpPaymentIdStr },
    include: {
      event: true,
    },
  });

  if (intent && intent.status === 'APPROVED') {
    return {
      received: true,
      approved: true,
      idempotent: true,
      paymentIntentId: intent.id,
    };
  }

  // Se o PaymentIntent foi localizado, usa o token da organização dele para consultar o pagamento real
  if (!intent) {
    return { received: true, ignored: true, reason: 'PAYMENT_INTENT_NOT_FOUND' };
  }

  let mpPayment;
  if (mockMode && fetchImpl === global.fetch && mpPaymentIdStr.startsWith('mock_mp_')) {
    mpPayment = {
      id: mpPaymentIdStr,
      status: 'approved',
      external_reference: intent.id,
      transaction_amount: Number((intent.amountCents / 100).toFixed(2)),
    };
  } else {
    const accessToken = await getValidOrganizationAccessToken(
      prisma,
      intent.event.organizationId,
      { fetchImpl, mockMode }
    );

    const response = await fetchImpl(
      `${env.MP_API_BASE_URL}/v1/payments/${encodeURIComponent(mpPaymentIdStr)}`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
        },
      }
    );

    mpPayment = await response.json().catch(() => null);
    if (!response.ok || !mpPayment) {
      throw new AppError(
        'Não foi possível confirmar o status do pagamento na API do Mercado Pago.',
        502,
        'MP_PAYMENT_VERIFY_FAILED'
      );
    }
  }

  const mpStatus = String(mpPayment.status || '').toLowerCase();

  if (mpPayment.external_reference && String(mpPayment.external_reference) !== intent.id) {
    throw new AppError(
      'Divergência de external_reference no pagamento Mercado Pago.',
      422,
      'MP_EXTERNAL_REFERENCE_MISMATCH'
    );
  }

  if (mpPayment.transaction_amount !== undefined) {
    const paidCents = Math.round(Number(mpPayment.transaction_amount) * 100);
    if (paidCents !== intent.amountCents) {
      throw new AppError(
        'Divergência de valor monetário no pagamento Mercado Pago.',
        422,
        'MP_AMOUNT_MISMATCH'
      );
    }
  }

  if (mpStatus === 'approved') {
    const approval = await approvePaymentIntentAtomically(
      prisma,
      intent.id,
      mpPaymentIdStr
    );
    return {
      received: true,
      approved: true,
      idempotent: approval.idempotent,
      paymentIntentId: intent.id,
    };
  }

  if (mpStatus === 'rejected' || mpStatus === 'cancelled') {
    await prisma.paymentIntent.updateMany({
      where: { id: intent.id, status: 'PENDING' },
      data: { status: 'REJECTED' },
    });
  }

  return {
    received: true,
    approved: false,
    mpStatus,
    paymentIntentId: intent.id,
  };
}

module.exports = {
  createOAuthStateToken,
  verifyOAuthStateToken,
  buildOAuthAuthorizationUrl,
  handleOAuthCallback,
  getValidOrganizationAccessToken,
  createPixRechargeIntent,
  approvePaymentIntentAtomically,
  processMercadoPagoWebhook,
};
