'use strict';

const express = require('express');
const { z } = require('zod');
const { AppError } = require('../lib/errors');
const { validate } = require('../middleware/validate');
const { authenticate, requireRoles } = require('../middleware/auth');
const { operatorLimiter } = require('../middleware/rateLimiter');
const {
  REVERSAL_WINDOW_MS,
  chargeStallSale,
  reverseStallSale,
} = require('../services/ledgerService');

const router = express.Router();

router.use(
  authenticate,
  operatorLimiter,
  requireRoles('STALL_OPERATOR', 'EVENT_ADMIN', 'SUPER_ADMIN')
);

const chargeSchema = z
  .object({
    stallId: z.string().uuid('Barraca inválida.'),
    qrContent: z.string().trim().min(6, 'QR Code inválido.').max(512),
    items: z
      .array(
        z
          .object({
            productId: z.string().uuid('Produto inválido.'),
            quantity: z.number().int().min(1).max(200),
          })
          .strict()
      )
      .min(1, 'Selecione pelo menos 1 produto.')
      .max(50, 'Limite máximo de 50 itens por venda.'),
    idempotencyKey: z.string().trim().min(8).max(128),
  })
  .strict();

const reverseSchema = z
  .object({
    idempotencyKey: z.string().trim().min(8).max(128).optional(),
  })
  .strict();

/**
 * Lista barracas atribuídas ao operador logado e seus produtos ativos.
 */
router.get('/my-stalls', async (req, res, next) => {
  try {
    let where;
    if (req.user.role === 'STALL_OPERATOR') {
      const assignedIds = req.user.stallAssignments.map((sa) => sa.stallId);
      where = {
        id: { in: assignedIds },
        active: true,
      };
    } else if (req.user.role === 'EVENT_ADMIN') {
      where = {
        active: true,
        event: {
          organizationId: req.user.organizationId || '__none__',
          ...(req.user.eventId ? { id: req.user.eventId } : {}),
        },
      };
    } else {
      where = { active: true };
    }

    const stalls = await req.prisma.stall.findMany({
      where,
      orderBy: { name: 'asc' },
      include: {
        event: {
          select: {
            id: true,
            name: true,
            status: true,
          },
        },
        products: {
          where: { active: true },
          orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        },
      },
    });

    return res.json({ stalls });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/stall/charge — Cobrança ultra-rápida com idempotencyKey e débito atômico condicional.
 */
router.post('/charge', validate(chargeSchema), async (req, res, next) => {
  try {
    const result = await chargeStallSale(req.prisma, {
      operatorId: req.user.id,
      userRole: req.user.role,
      userOrgId: req.user.organizationId,
      userEventId: req.user.eventId,
      stallId: req.body.stallId,
      qrContent: req.body.qrContent,
      items: req.body.items,
      idempotencyKey: req.body.idempotencyKey,
    });

    return res.json({
      success: true,
      idempotent: result.idempotent,
      transaction: result.transaction,
      card: {
        shortCode: result.card.shortCode,
        holderName: result.card.holderName,
        remainingBalanceCents: result.remainingBalanceCents,
      },
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * Histórico das últimas 10 vendas da barraca com status de estorno (até 5 minutos).
 */
router.get('/:stallId/recent-sales', async (req, res, next) => {
  try {
    const stall = await req.prisma.stall.findUnique({
      where: { id: req.params.stallId },
      include: {
        event: true,
        operators: { where: { userId: req.user.id } },
      },
    });

    if (!stall) {
      throw new AppError('Barraca não encontrada.', 404, 'STALL_NOT_FOUND');
    }

    if (req.user.role === 'STALL_OPERATOR' && stall.operators.length === 0) {
      throw new AppError('Sem acesso a esta barraca.', 403, 'STALL_ACCESS_DENIED');
    }
    if (
      req.user.role === 'EVENT_ADMIN' &&
      (stall.event.organizationId !== req.user.organizationId ||
        (req.user.eventId && stall.eventId !== req.user.eventId))
    ) {
      throw new AppError('Sem acesso a esta barraca.', 403, 'FORBIDDEN');
    }

    const sales = await req.prisma.transaction.findMany({
      where: {
        stallId: stall.id,
        type: 'DEBIT_SALE',
      },
      orderBy: { createdAt: 'desc' },
      take: 10,
      include: {
        card: {
          select: { shortCode: true, holderName: true, status: true },
        },
        operator: {
          select: { id: true, name: true },
        },
        relatedTransactions: {
          where: { type: 'CHARGE_REVERSAL' },
          select: { id: true, createdAt: true },
        },
      },
    });

    const nowMs = Date.now();

    return res.json({
      sales: sales.map((s) => {
        const alreadyReversed = s.relatedTransactions.length > 0;
        const ageMs = nowMs - new Date(s.createdAt).getTime();
        const withinWindow = ageMs <= REVERSAL_WINDOW_MS;
        return {
          id: s.id,
          amountCents: s.amountCents,
          balanceAfterCents: s.balanceAfterCents,
          itemsJson: s.itemsJson || [],
          createdAt: s.createdAt,
          cardShortCode: s.card.shortCode,
          cardHolderName: s.card.holderName,
          operatorName: s.operator?.name || null,
          alreadyReversed,
          canReverse:
            !alreadyReversed &&
            withinWindow &&
            stall.event.status === 'ACTIVE' &&
            s.card.status === 'ACTIVE',
          secondsRemainingToReverse: alreadyReversed
            ? 0
            : Math.max(0, Math.floor((REVERSAL_WINDOW_MS - ageMs) / 1000)),
        };
      }),
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/stall/transactions/:transactionId/reverse — Estorno auditado (CHARGE_REVERSAL) em até 5 min.
 */
router.post(
  '/transactions/:transactionId/reverse',
  validate(reverseSchema),
  async (req, res, next) => {
    try {
      const result = await reverseStallSale(req.prisma, {
        operatorId: req.user.id,
        userRole: req.user.role,
        userOrgId: req.user.organizationId,
        userEventId: req.user.eventId,
        transactionId: req.params.transactionId,
        idempotencyKey: req.body.idempotencyKey,
      });

      return res.json({
        success: true,
        idempotent: result.idempotent,
        transaction: result.transaction,
        card: {
          shortCode: result.card.shortCode,
          balanceCents: result.card.balanceCents,
        },
      });
    } catch (err) {
      return next(err);
    }
  }
);

module.exports = router;
