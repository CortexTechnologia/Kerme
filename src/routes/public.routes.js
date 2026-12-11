'use strict';

const express = require('express');
const { z } = require('zod');
const { env } = require('../config/env');
const { AppError } = require('../lib/errors');
const { validate } = require('../middleware/validate');
const {
  publicReadLimiter,
  pixCreationLimiter,
} = require('../middleware/rateLimiter');
const {
  MIN_CREDIT_CARD_RECHARGE_CENTS,
  quoteOnlineRecharge,
  createOnlineRechargeIntent,
  handleGatewayWebhook,
  signWooviWebhookPayload,
} = require('../services/payments/paymentOrchestrator');
const {
  getLegalDocument,
  assertTermsAccepted,
  recordLegalAcceptance,
} = require('../services/legalTermsService');

const router = express.Router();

/**
 * GET /api/public/legal/terms/:documentType
 * Retorna o texto integral versionado e hash SHA-256 dos termos legais (INSTITUTION_TERMS | PARTICIPANT_RECHARGE_TERMS).
 */
router.get('/legal/terms/:documentType', publicReadLimiter, (req, res, next) => {
  try {
    const doc = getLegalDocument(req.params.documentType);
    return res.json({
      document: {
        documentType: doc.documentType,
        version: doc.version,
        effectiveDate: doc.effectiveDate,
        title: doc.title,
        shortTitle: doc.shortTitle,
        summaryBullets: doc.summaryBullets,
        sections: doc.sections,
        hashSha256: doc.hashSha256,
      },
    });
  } catch (err) {
    return next(err);
  }
});

const quoteSchema = z
  .object({
    creditAmountCents: z.number().int().min(100).max(200000),
    paymentMethod: z.enum(['PIX', 'CREDIT_CARD']).default('PIX'),
  })
  .strict();

// Proíbe explicitamente dados brutos de cartão no backend Node.js (somente creditCardToken!)
const checkoutSchema = z
  .object({
    creditAmountCents: z
      .number()
      .int('Valor deve ser informado em centavos inteiros.')
      .min(100, 'Valor mínimo inválido.')
      .max(200000, 'Valor máximo por recarga online é de R$ 2.000,00.'),
    paymentMethod: z.enum(['PIX', 'CREDIT_CARD']).default('PIX'),
    creditCardToken: z.string().trim().min(6).max(256).optional(),
    idempotencyKey: z.string().trim().min(8).max(128),
    acceptedTerms: z.literal(true, {
      errorMap: () => ({
        message: 'É obrigatório aceitar os Termos do Cartão Cashless e Taxa de Conveniência para recarregar.',
      }),
    }),
    termsVersion: z.string().trim().min(1).max(40).optional(),
  })
  .strict();

// Alias legado para POST /api/public/cards/:publicToken/pix (também .strict() contra vazamento PCI)
const legacyPixSchema = z
  .object({
    amountCents: z.number().int().min(100).max(200000),
    payerEmail: z.string().trim().email().optional(),
    idempotencyKey: z.string().trim().min(8).max(128),
  })
  .strict();

function serializePaymentIntent(pi) {
  if (!pi) return null;
  return {
    id: pi.id,
    paymentMethod: pi.paymentMethod || 'PIX',
    gateway: pi.gateway || 'MOCK',
    creditAmountCents: pi.creditAmountCents || pi.amountCents,
    convenienceFeeCents: pi.convenienceFeeCents || 0,
    chargedTotalCents: pi.chargedTotalCents || pi.amountCents,
    amountCents: pi.creditAmountCents || pi.amountCents,
    status: pi.status,
    qrCode: pi.qrCode || null,
    qrCodeBase64: pi.qrCodeBase64 || null,
    expiresAt: pi.expiresAt || null,
    paidAt: pi.paidAt || null,
  };
}

/**
 * GET /api/public/cards/:publicToken
 * Página pública ultra-leve do participante (sem login).
 */
router.get('/cards/:publicToken', publicReadLimiter, async (req, res, next) => {
  try {
    const publicToken = String(req.params.publicToken || '').trim();
    const card = await req.prisma.card.findUnique({
      where: { publicToken },
      include: {
        event: {
          include: {
            organization: {
              select: {
                id: true,
                name: true,
                wooviSubaccountId: true,
                wooviPixKey: true,
                asaasWalletId: true,
                mpUserId: true,
              },
            },
          },
        },
        transactions: {
          orderBy: { createdAt: 'desc' },
          take: 50,
          include: {
            stall: {
              select: { name: true },
            },
          },
        },
        paymentIntents: {
          where: {
            status: 'PENDING',
            expiresAt: { gt: new Date() },
          },
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
    });

    if (!card) {
      throw new AppError('Cartão não encontrado ou QR Code inválido.', 404, 'CARD_NOT_FOUND');
    }

    const org = card.event.organization;
    const pixReady =
      Boolean(org.wooviSubaccountId || org.wooviPixKey || org.mpUserId) ||
      env.GATEWAY_MOCK_MODE;
    const cardReady = Boolean(org.asaasWalletId) || env.GATEWAY_MOCK_MODE;

    const activeStalls = await req.prisma.stall.findMany({
      where: { eventId: card.eventId, active: true },
      select: { id: true },
    });

    const pendingIntent = card.paymentIntents[0]
      ? serializePaymentIntent(card.paymentIntents[0])
      : null;

    return res.json({
      card: {
        shortCode: card.shortCode,
        holderName: card.holderName,
        balanceCents: card.balanceCents,
        status: card.status,
      },
      event: {
        id: card.event.id,
        name: card.event.name,
        slug: card.event.slug,
        status: card.event.status,
        minRechargeCents: card.event.minRechargeCents,
        minCreditCardCents: MIN_CREDIT_CARD_RECHARGE_CENTS,
        allowRefunds: card.event.allowRefunds,
        residualDonationMessage: card.event.residualDonationMessage,
        organizationName: org.name,
        activeStallsCount: activeStalls.length,
        pixReady,
        cardReady,
        mpReady: pixReady,
        gatewayMockMode: env.GATEWAY_MOCK_MODE,
        mpMockMode: env.GATEWAY_MOCK_MODE,
        feeConfig: {
          wooviPixFeeBps: env.WOOVI_PIX_FEE_BPS,
          wooviPixMinFeeCents: env.WOOVI_PIX_MIN_FEE_CENTS,
          wooviPixMaxFeeCents: env.WOOVI_PIX_MAX_FEE_CENTS,
          asaasCardFixedFeeCents: env.ASAAS_CARD_FIXED_FEE_CENTS,
          asaasCardPercentBps: env.ASAAS_CARD_PERCENT_BPS,
        },
        legalTerms: {
          documentType: 'PARTICIPANT_RECHARGE_TERMS',
          version: getLegalDocument('PARTICIPANT_RECHARGE_TERMS').version,
          hashSha256: getLegalDocument('PARTICIPANT_RECHARGE_TERMS').hashSha256,
        },
      },
      pendingPix: pendingIntent,
      pendingPayment: pendingIntent,
      statement: card.transactions.map((t) => ({
        id: t.id,
        type: t.type,
        amountCents: t.amountCents,
        balanceAfterCents: t.balanceAfterCents,
        stallName: t.stall?.name || null,
        itemsJson: t.itemsJson || null,
        createdAt: t.createdAt,
      })),
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /api/public/cards/:publicToken/menu
 * Retorna cardápio e atrações públicos (todas as barracas ativas e seus produtos ativos).
 */
router.get('/cards/:publicToken/menu', publicReadLimiter, async (req, res, next) => {
  try {
    const publicToken = String(req.params.publicToken || '').trim();
    const card = await req.prisma.card.findUnique({
      where: { publicToken },
      include: {
        event: {
          include: {
            organization: {
              select: { name: true },
            },
          },
        },
      },
    });

    if (!card) {
      throw new AppError('Cartão não encontrado ou QR Code inválido.', 404, 'CARD_NOT_FOUND');
    }

    const stalls = await req.prisma.stall.findMany({
      where: {
        eventId: card.eventId,
        active: true,
      },
      orderBy: { name: 'asc' },
      include: {
        products: {
          where: { active: true },
          orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
          select: {
            id: true,
            name: true,
            priceCents: true,
            color: true,
          },
        },
      },
    });

    return res.json({
      card: {
        shortCode: card.shortCode,
        balanceCents: card.balanceCents,
        status: card.status,
      },
      event: {
        id: card.event.id,
        name: card.event.name,
        status: card.event.status,
        organizationName: card.event.organization.name,
      },
      stalls: stalls.map((st) => {
        const prices = st.products.map((p) => p.priceCents);
        return {
          id: st.id,
          name: st.name,
          itemsCount: st.products.length,
          minPriceCents: prices.length > 0 ? Math.min(...prices) : null,
          products: st.products,
        };
      }),
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/public/cards/:publicToken/checkout/quote
 * Retorna a cotação transparente (Crédito + Taxa de Conveniência = Total a Pagar).
 */
router.post(
  '/cards/:publicToken/checkout/quote',
  publicReadLimiter,
  validate(quoteSchema),
  async (req, res, next) => {
    try {
      const breakdown = await quoteOnlineRecharge(req.prisma, {
        publicToken: req.params.publicToken,
        creditAmountCents: req.body.creditAmountCents,
        paymentMethod: req.body.paymentMethod,
      });

      return res.json({
        paymentMethod: breakdown.paymentMethod,
        creditAmountCents: breakdown.creditAmountCents,
        convenienceFeeCents: breakdown.convenienceFeeCents,
        chargedTotalCents: breakdown.chargedTotalCents,
      });
    } catch (err) {
      return next(err);
    }
  }
);

/**
 * POST /api/public/cards/:publicToken/checkout
 * Cria cobrança online via Woovi (Pix) ou Asaas (Cartão de Crédito tokenizado).
 */
router.post(
  '/cards/:publicToken/checkout',
  pixCreationLimiter,
  validate(checkoutSchema),
  async (req, res, next) => {
    try {
      assertTermsAccepted(
        {
          acceptedTerms: req.body.acceptedTerms,
          termsVersion: req.body.termsVersion,
        },
        'PARTICIPANT_RECHARGE_TERMS'
      );

      const result = await createOnlineRechargeIntent(req.prisma, {
        publicToken: req.params.publicToken,
        creditAmountCents: req.body.creditAmountCents,
        paymentMethod: req.body.paymentMethod,
        creditCardToken: req.body.creditCardToken,
        remoteIp: req.ip,
        idempotencyKey: req.body.idempotencyKey,
      });

      let legalAcceptance = null;
      if (!result.idempotent && result.paymentIntent) {
        const pi = result.paymentIntent;
        const eventInfo = await req.prisma.event.findUnique({
          where: { id: pi.eventId },
          select: {
            organizationId: true,
            allowRefunds: true,
            residualDonationMessage: true,
          },
        });
        const cardInfo = await req.prisma.card.findUnique({
          where: { id: pi.cardId },
          select: { shortCode: true, holderName: true },
        });
        legalAcceptance = await recordLegalAcceptance(req.prisma, {
          documentType: 'PARTICIPANT_RECHARGE_TERMS',
          organizationId: eventInfo?.organizationId || null,
          eventId: pi.eventId,
          cardId: pi.cardId,
          paymentIntentId: pi.id,
          signerName: cardInfo?.holderName || null,
          ipAddress: req.ip,
          userAgent: req.headers['user-agent'],
          metadataJson: {
            cardShortCode: cardInfo?.shortCode || null,
            paymentMethod: pi.paymentMethod,
            creditAmountCents: pi.creditAmountCents || pi.amountCents,
            convenienceFeeCents: pi.convenienceFeeCents || 0,
            chargedTotalCents: pi.chargedTotalCents || pi.amountCents,
            allowRefunds: Boolean(eventInfo?.allowRefunds),
            residualDonationMessage: eventInfo?.residualDonationMessage || null,
          },
        });
      }

      return res.status(result.idempotent ? 200 : 201).json({
        idempotent: result.idempotent,
        mockMode: result.mockMode,
        approvedImmediately: Boolean(result.approvedImmediately),
        cardBalanceCents: result.cardBalanceCents,
        paymentIntent: serializePaymentIntent(result.paymentIntent),
        ...(legalAcceptance
          ? {
              legalAcceptance: {
                id: legalAcceptance.id,
                documentVersion: legalAcceptance.documentVersion,
                documentHashSha256: legalAcceptance.documentHashSha256,
                acceptedAt: legalAcceptance.acceptedAt,
              },
            }
          : {}),
      });
    } catch (err) {
      return next(err);
    }
  }
);

/**
 * POST /api/public/cards/:publicToken/pix (alias retrocompatível para Pix Woovi)
 */
router.post(
  '/cards/:publicToken/pix',
  pixCreationLimiter,
  validate(legacyPixSchema),
  async (req, res, next) => {
    try {
      const result = await createOnlineRechargeIntent(req.prisma, {
        publicToken: req.params.publicToken,
        creditAmountCents: req.body.amountCents,
        paymentMethod: 'PIX',
        idempotencyKey: req.body.idempotencyKey,
      });

      return res.status(result.idempotent ? 200 : 201).json({
        idempotent: result.idempotent,
        mockMode: result.mockMode,
        paymentIntent: serializePaymentIntent(result.paymentIntent),
      });
    } catch (err) {
      return next(err);
    }
  }
);

async function handlePollPaymentStatus(req, res, next) {
  try {
    const card = await req.prisma.card.findUnique({
      where: { publicToken: req.params.publicToken },
      select: { id: true, balanceCents: true, status: true },
    });

    if (!card) {
      throw new AppError('Cartão não encontrado.', 404, 'CARD_NOT_FOUND');
    }

    const intent = await req.prisma.paymentIntent.findFirst({
      where: {
        id: req.params.paymentIntentId,
        cardId: card.id,
      },
    });

    if (!intent) {
      throw new AppError('Cobrança online não encontrada.', 404, 'PAYMENT_INTENT_NOT_FOUND');
    }

    return res.json({
      paymentIntent: serializePaymentIntent(intent),
      cardBalanceCents: card.balanceCents,
      cardStatus: card.status,
    });
  } catch (err) {
    return next(err);
  }
}

router.get('/cards/:publicToken/checkout/:paymentIntentId', publicReadLimiter, handlePollPaymentStatus);
router.get('/cards/:publicToken/pix/:paymentIntentId', publicReadLimiter, handlePollPaymentStatus);

async function handleMockApprovePayment(req, res, next) {
  try {
    if (env.isProd || !env.GATEWAY_MOCK_MODE) {
      throw new AppError('Endpoint indisponível fora do modo mock.', 404, 'NOT_FOUND');
    }

    const card = await req.prisma.card.findUnique({
      where: { publicToken: req.params.publicToken },
    });
    if (!card) {
      throw new AppError('Cartão não encontrado.', 404, 'CARD_NOT_FOUND');
    }

    const intent = await req.prisma.paymentIntent.findFirst({
      where: {
        id: req.params.paymentIntentId,
        cardId: card.id,
      },
    });

    if (!intent || !intent.gatewayPaymentId) {
      throw new AppError('Cobrança online não encontrada.', 404, 'PAYMENT_INTENT_NOT_FOUND');
    }

    let webhookResult;
    if (intent.paymentMethod === 'CREDIT_CARD') {
      const asaasBody = {
        event: 'PAYMENT_CONFIRMED',
        payment: {
          id: intent.gatewayPaymentId,
          externalReference: intent.id,
          value: Number((intent.chargedTotalCents / 100).toFixed(2)),
          status: 'CONFIRMED',
        },
      };
      webhookResult = await handleGatewayWebhook(req.prisma, 'ASAAS', {
        headers: { 'asaas-access-token': env.ASAAS_WEBHOOK_TOKEN },
        rawBody: JSON.stringify(asaasBody),
        body: asaasBody,
        mockMode: true,
      });
    } else {
      const wooviBody = {
        event: 'OPENPIX:CHARGE_COMPLETED',
        charge: {
          correlationID: intent.gatewayPaymentId,
          value: intent.chargedTotalCents,
          status: 'COMPLETED',
        },
      };
      const rawStr = JSON.stringify(wooviBody);
      const signature = signWooviWebhookPayload(rawStr, env.WOOVI_WEBHOOK_SECRET);

      webhookResult = await handleGatewayWebhook(req.prisma, 'WOOVI', {
        headers: { 'x-webhook-signature': signature },
        rawBody: rawStr,
        body: wooviBody,
        mockMode: true,
      });
    }

    const updatedCard = await req.prisma.card.findUnique({
      where: { id: card.id },
    });

    return res.json({
      ...webhookResult,
      cardBalanceCents: updatedCard.balanceCents,
    });
  } catch (err) {
    return next(err);
  }
}

router.post(
  '/cards/:publicToken/checkout/:paymentIntentId/mock-approve',
  publicReadLimiter,
  handleMockApprovePayment
);
router.post(
  '/cards/:publicToken/pix/:paymentIntentId/mock-approve',
  publicReadLimiter,
  handleMockApprovePayment
);

module.exports = router;
