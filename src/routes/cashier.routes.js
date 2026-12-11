'use strict';

const express = require('express');
const { z } = require('zod');
const { AppError } = require('../lib/errors');
const { validate } = require('../middleware/validate');
const {
  authenticate,
  requireRoles,
  assertEventAccess,
} = require('../middleware/auth');
const { operatorLimiter } = require('../middleware/rateLimiter');
const {
  extractPublicToken,
  rechargePhysicalCard,
  refundPhysicalCard,
  transferLostCard,
  getCashierSessionSummary,
  closeCashierSession,
} = require('../services/ledgerService');

const router = express.Router();

router.use(
  authenticate,
  operatorLimiter,
  requireRoles('CASHIER', 'EVENT_ADMIN', 'SUPER_ADMIN')
);

async function resolveCashierEvent(req, explicitEventId) {
  const targetEventId = explicitEventId || req.user.eventId;

  if (targetEventId) {
    const event = await req.prisma.event.findUnique({
      where: { id: targetEventId },
      include: {
        organization: { select: { id: true, name: true } },
      },
    });
    assertEventAccess(req.user, event);
    return event;
  }

  // Fallback para EVENT_ADMIN / CASHIER sem eventId explícito: busca o evento ativo mais recente da organização
  const where =
    req.user.role === 'SUPER_ADMIN'
      ? { status: 'ACTIVE' }
      : { organizationId: req.user.organizationId || '__none__' };

  const event = await req.prisma.event.findFirst({
    where,
    orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
    include: {
      organization: { select: { id: true, name: true } },
    },
  });

  if (!event) {
    throw new AppError('Nenhum evento encontrado para este operador de caixa.', 404, 'EVENT_NOT_FOUND');
  }
  assertEventAccess(req.user, event);
  return event;
}

const openSessionSchema = z.object({
  eventId: z.string().uuid().optional(),
  openingFloatCents: z
    .number()
    .int()
    .min(0, 'Fundo de troco não pode ser negativo.')
    .max(5000000),
});

const closeSessionSchema = z.object({
  countedCashCents: z
    .number()
    .int()
    .min(0, 'Valor conferido não pode ser negativo.')
    .max(50000000),
  notes: z.string().trim().max(500).optional(),
});

const rechargeSchema = z.object({
  cashierSessionId: z.string().uuid('Turno de caixa inválido.'),
  cardIdentifier: z.string().trim().min(3, 'Informe ou escaneie o cartão.'),
  amountCents: z
    .number()
    .int()
    .min(100, 'Valor mínimo de recarga presencial é R$ 1,00.')
    .max(500000),
  method: z.enum(['CASH', 'POS_DEBIT', 'POS_CREDIT']),
  holderName: z.string().trim().max(120).optional(),
  idempotencyKey: z.string().trim().min(8).max(128),
});

const refundSchema = z.object({
  cashierSessionId: z.string().uuid('Turno de caixa inválido.'),
  cardIdentifier: z.string().trim().min(3, 'Informe ou escaneie o cartão.'),
  amountCents: z.number().int().min(1).max(500000).optional(),
  idempotencyKey: z.string().trim().min(8).max(128),
});

const transferSchema = z.object({
  cashierSessionId: z.string().uuid('Turno de caixa inválido.'),
  sourceCardIdentifier: z.string().trim().min(3, 'Informe o cartão antigo a ser bloqueado.'),
  targetCardIdentifier: z.string().trim().min(3, 'Escaneie ou informe o novo cartão de destino.'),
  idempotencyKey: z.string().trim().min(8).max(128),
});

/**
 * Contexto do Caixa (/caixa): evento vinculado e turno aberto atual (se houver).
 */
router.get('/context', async (req, res, next) => {
  try {
    const event = await resolveCashierEvent(
      req,
      req.query.eventId ? String(req.query.eventId) : undefined
    );

    const openSession = await req.prisma.cashierSession.findFirst({
      where: {
        eventId: event.id,
        operatorId: req.user.id,
        status: 'OPEN',
      },
      orderBy: { openedAt: 'desc' },
    });

    const activeSessionSummary = openSession
      ? await getCashierSessionSummary(req.prisma, openSession.id)
      : null;

    const recentClosedSessions = await req.prisma.cashierSession.findMany({
      where: {
        eventId: event.id,
        operatorId: req.user.id,
        status: 'CLOSED',
      },
      orderBy: { closedAt: 'desc' },
      take: 5,
    });

    return res.json({
      event: {
        id: event.id,
        name: event.name,
        status: event.status,
        allowRefunds: event.allowRefunds,
        minRechargeCents: event.minRechargeCents,
        organizationName: event.organization.name,
      },
      openSession: activeSessionSummary,
      recentClosedSessions,
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * Abre Turno de Caixa (CashierSession) informando fundo de troco inicial em centavos.
 */
router.post('/sessions/open', validate(openSessionSchema), async (req, res, next) => {
  try {
    const event = await resolveCashierEvent(req, req.body.eventId);

    if (event.status !== 'ACTIVE') {
      throw new AppError(
        'Não é possível abrir turno de caixa em um evento encerrado ou em rascunho.',
        409,
        'EVENT_NOT_ACTIVE'
      );
    }

    const alreadyOpen = await req.prisma.cashierSession.findFirst({
      where: {
        eventId: event.id,
        operatorId: req.user.id,
        status: 'OPEN',
      },
    });

    if (alreadyOpen) {
      const summary = await getCashierSessionSummary(req.prisma, alreadyOpen.id);
      return res.json({ ...summary, alreadyOpen: true });
    }

    const created = await req.prisma.cashierSession.create({
      data: {
        eventId: event.id,
        operatorId: req.user.id,
        status: 'OPEN',
        openingFloatCents: req.body.openingFloatCents,
      },
    });

    const summary = await getCashierSessionSummary(req.prisma, created.id);
    return res.status(201).json(summary);
  } catch (err) {
    return next(err);
  }
});

/**
 * Resumo atualizado de um turno de caixa específico.
 */
router.get('/sessions/:sessionId', async (req, res, next) => {
  try {
    const summary = await getCashierSessionSummary(req.prisma, req.params.sessionId);
    const event = await req.prisma.event.findUnique({
      where: { id: summary.session.eventId },
    });
    assertEventAccess(req.user, event);

    if (
      req.user.role === 'CASHIER' &&
      summary.session.operatorId !== req.user.id
    ) {
      throw new AppError('Acesso negado ao turno de outro operador.', 403, 'FORBIDDEN');
    }

    return res.json(summary);
  } catch (err) {
    return next(err);
  }
});

/**
 * Fecha Turno de Caixa registrando valor conferido em espécie e eventual quebra/sobra.
 */
router.post(
  '/sessions/:sessionId/close',
  validate(closeSessionSchema),
  async (req, res, next) => {
    try {
      const summary = await closeCashierSession(req.prisma, {
        sessionId: req.params.sessionId,
        operatorId: req.user.id,
        countedCashCents: req.body.countedCashCents,
        notes: req.body.notes,
      });
      return res.json(summary);
    } catch (err) {
      return next(err);
    }
  }
);

/**
 * Busca cartão por QR Code / publicToken, shortCode (ex: KRM-4829) ou nome do portador.
 */
router.get('/cards/lookup', async (req, res, next) => {
  try {
    const query = String(req.query.q || '').trim();
    if (!query) {
      throw new AppError('Informe o código curto, nome do portador ou escaneie o QR Code.', 400, 'QUERY_REQUIRED');
    }

    const event = await resolveCashierEvent(
      req,
      req.query.eventId ? String(req.query.eventId) : undefined
    );

    const extractedToken = extractPublicToken(query);

    // 1) Busca exata por publicToken
    const byToken = await req.prisma.card.findUnique({
      where: { publicToken: extractedToken },
      include: {
        transactions: {
          orderBy: { createdAt: 'desc' },
          take: 15,
          include: {
            stall: { select: { name: true } },
          },
        },
      },
    });

    if (byToken && byToken.eventId === event.id) {
      return res.json({ cards: [byToken], exactMatch: byToken });
    }

    // 2) Busca exata por shortCode
    const byShort = await req.prisma.card.findUnique({
      where: {
        eventId_shortCode: {
          eventId: event.id,
          shortCode: query.toUpperCase(),
        },
      },
      include: {
        transactions: {
          orderBy: { createdAt: 'desc' },
          take: 15,
          include: {
            stall: { select: { name: true } },
          },
        },
      },
    });

    if (byShort) {
      return res.json({ cards: [byShort], exactMatch: byShort });
    }

    // 3) Busca parcial por shortCode ou holderName (suporte a cartão perdido)
    const matches = await req.prisma.card.findMany({
      where: {
        eventId: event.id,
        OR: [
          { shortCode: { contains: query.toUpperCase() } },
          { holderName: { contains: query, mode: 'insensitive' } },
        ],
      },
      orderBy: { createdAt: 'desc' },
      take: 15,
      include: {
        transactions: {
          orderBy: { createdAt: 'desc' },
          take: 10,
          include: {
            stall: { select: { name: true } },
          },
        },
      },
    });

    if (matches.length === 0) {
      throw new AppError('Nenhum cartão encontrado para a busca informada.', 404, 'CARD_NOT_FOUND');
    }

    return res.json({
      cards: matches,
      exactMatch: matches.length === 1 ? matches[0] : null,
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * Recarga Presencial (CASH, POS_DEBIT, POS_CREDIT).
 */
router.post('/recharge', validate(rechargeSchema), async (req, res, next) => {
  try {
    const result = await rechargePhysicalCard(req.prisma, {
      operatorId: req.user.id,
      cashierSessionId: req.body.cashierSessionId,
      cardIdentifier: req.body.cardIdentifier,
      amountCents: req.body.amountCents,
      method: req.body.method,
      holderName: req.body.holderName,
      idempotencyKey: req.body.idempotencyKey,
    });

    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

/**
 * Reembolso / Saque em Dinheiro (REFUND_CASH).
 */
router.post('/refund', validate(refundSchema), async (req, res, next) => {
  try {
    const result = await refundPhysicalCard(req.prisma, {
      operatorId: req.user.id,
      cashierSessionId: req.body.cashierSessionId,
      cardIdentifier: req.body.cardIdentifier,
      amountCents: req.body.amountCents,
      idempotencyKey: req.body.idempotencyKey,
    });

    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

/**
 * Bloqueio de Cartão Perdido e Transferência Atômica de Saldo (TRANSFER_OUT / TRANSFER_IN).
 */
router.post('/transfer', validate(transferSchema), async (req, res, next) => {
  try {
    const result = await transferLostCard(req.prisma, {
      operatorId: req.user.id,
      cashierSessionId: req.body.cashierSessionId,
      sourceCardIdentifier: req.body.sourceCardIdentifier,
      targetCardIdentifier: req.body.targetCardIdentifier,
      idempotencyKey: req.body.idempotencyKey,
    });

    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
