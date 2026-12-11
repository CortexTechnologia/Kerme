'use strict';

const express = require('express');
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const { env } = require('../config/env');
const { AppError } = require('../lib/errors');
const { generatePublicToken, generateShortCode } = require('../lib/crypto');
const { validate } = require('../middleware/validate');
const {
  authenticate,
  requireRoles,
  assertOrgAccess,
  assertEventAccess,
} = require('../middleware/auth');
const { operatorLimiter, lookupLimiter } = require('../middleware/rateLimiter');
const {
  closeEventAndConvertResiduals,
  getEventFinancialReport,
  generateFinancialReportCsv,
} = require('../services/ledgerService');
const {
  onboardOrganizationReceivers,
} = require('../services/payments/paymentOrchestrator');
const {
  lookupCnpj,
  lookupCep,
} = require('../services/documentLookupService');

const router = express.Router();

router.use(authenticate, operatorLimiter, requireRoles('EVENT_ADMIN', 'SUPER_ADMIN'));

async function loadAndAuthorizeEvent(req, eventId) {
  const event = await req.prisma.event.findUnique({
    where: { id: eventId },
    include: {
      organization: {
        select: {
          id: true,
          name: true,
          document: true,
          mpUserId: true,
          mpTokenExpiresAt: true,
        },
      },
    },
  });
  assertEventAccess(req.user, event);
  return event;
}

const updateSettingsSchema = z.object({
  status: z.enum(['DRAFT', 'ACTIVE']).optional(),
  allowRefunds: z.boolean().optional(),
  minRechargeCents: z.number().int().min(100).max(100000).optional(),
  residualDonationMessage: z.string().trim().min(10).max(1000).optional(),
});

const stallSchema = z.object({
  name: z.string().trim().min(2, 'Nome da barraca é obrigatório.').max(100),
  active: z.boolean().default(true),
});

const updateStallSchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  active: z.boolean().optional(),
});

const productSchema = z.object({
  name: z.string().trim().min(2, 'Nome do produto é obrigatório.').max(100),
  priceCents: z.number().int().min(50, 'Preço mínimo é R$ 0,50 (50 centavos).').max(500000),
  color: z.string().trim().max(30).nullable().optional(),
  icon: z.string().trim().max(16).nullable().optional(),
  active: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(9999).default(0),
});

const updateProductSchema = productSchema.partial();

const createOperatorSchema = z.object({
  name: z.string().trim().min(2, 'Nome do operador é obrigatório.').max(120),
  email: z.string().trim().email('E-mail inválido.'),
  password: z.string().min(6, 'A senha deve ter no mínimo 6 caracteres.').max(100),
  role: z.enum(['CASHIER', 'STALL_OPERATOR']),
  stallIds: z.array(z.string().uuid()).default([]),
});

const updateOperatorSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  password: z.string().min(6).max(100).optional(),
  active: z.boolean().optional(),
  stallIds: z.array(z.string().uuid()).optional(),
});

const generateBatchCardsSchema = z.object({
  quantity: z
    .number()
    .int()
    .min(1, 'Gere pelo menos 1 cartão.')
    .max(500, 'Máximo de 500 cartões por lote.'),
  prefix: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9]{2,6}$/, 'Prefixo deve ter 2 a 6 letras/números (ex: KRM).')
    .default('KRM'),
  batchCode: z.string().trim().max(40).optional(),
});

const closeEventSchema = z.object({
  confirmStep1: z.literal(true, {
    errorMap: () => ({ message: 'Confirmação da primeira etapa é obrigatória.' }),
  }),
  confirmPhrase: z.literal('ENCERRAR', {
    errorMap: () => ({ message: 'Digite exatamente ENCERRAR na segunda etapa de confirmação.' }),
  }),
});

const paymentSetupSchema = z.object({
  organizationId: z.string().uuid().optional(),
  document: z.string().trim().min(11, 'Informe um CNPJ ou CPF válido.').max(25),
  wooviPixKeyType: z
    .enum(['CNPJ', 'CPF', 'EMAIL', 'PHONE', 'EVP'])
    .default('CNPJ'),
  wooviPixKey: z.string().trim().min(3, 'Chave Pix é obrigatória.').max(140),
  // Campos opcionais (hidratados pela BrasilAPI no CNPJ, ou preenchidos no fallback CPF)
  name: z.string().trim().max(140).optional(),
  postalCode: z.string().trim().max(12).optional(),
  address: z.string().trim().max(160).optional(),
  addressNumber: z.string().trim().max(20).optional(),
  province: z.string().trim().max(80).optional(),
  phone: z.string().trim().max(25).optional(),
});

const paymentOnboardingSchema = z.object({
  name: z.string().trim().min(2, 'Razão Social / Nome é obrigatório.').max(140),
  document: z.string().trim().min(11, 'CPF ou CNPJ inválido.').max(25),
  email: z.string().trim().email('E-mail financeiro inválido.'),
  phone: z.string().trim().min(10, 'Telefone / WhatsApp inválido.').max(25),
  address: z.string().trim().min(3, 'Endereço é obrigatório.').max(160),
  addressNumber: z.string().trim().min(1, 'Número é obrigatório.').max(20),
  province: z.string().trim().min(2, 'Bairro é obrigatório.').max(80),
  postalCode: z.string().trim().min(8, 'CEP inválido.').max(12),
  wooviPixKey: z.string().trim().min(3, 'Chave Pix para recebimento Woovi é obrigatória.').max(140),
  wooviPixKeyType: z
    .enum(['CNPJ', 'CPF', 'EMAIL', 'PHONE', 'EVP'])
    .default('CNPJ'),
  bankCode: z.string().trim().min(3, 'Código do banco inválido (ex: 341, 001, 260).').max(6),
  bankAgency: z.string().trim().min(2, 'Agência bancária é obrigatória.').max(10),
  bankAccount: z.string().trim().min(2, 'Número da conta é obrigatório.').max(20),
  bankAccountDigit: z.string().trim().max(4).default('0'),
  bankAccountType: z
    .enum(['CONTA_CORRENTE', 'CONTA_POUPANCA'])
    .default('CONTA_CORRENTE'),
});

/**
 * Lista eventos da organização do EVENT_ADMIN (ou todos para SUPER_ADMIN).
 */
router.get('/events', async (req, res, next) => {
  try {
    const where =
      req.user.role === 'SUPER_ADMIN'
        ? {}
        : {
            organizationId: req.user.organizationId || '__none__',
            ...(req.user.eventId ? { id: req.user.eventId } : {}),
          };

    const events = await req.prisma.event.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        organization: {
          select: {
            id: true,
            name: true,
            document: true,
            mpUserId: true,
            mpTokenExpiresAt: true,
          },
        },
        _count: {
          select: {
            stalls: true,
            cards: true,
          },
        },
      },
    });

    return res.json({
      events: events.map((ev) => ({
        ...ev,
        mpConnected: Boolean(ev.organization.mpUserId),
      })),
      mpMockMode: env.MP_MOCK_MODE,
      frontendUrl: env.FRONTEND_URL,
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * Atualiza configurações operacionais do evento.
 */
router.patch(
  '/events/:eventId/settings',
  validate(updateSettingsSchema),
  async (req, res, next) => {
    try {
      const event = await loadAndAuthorizeEvent(req, req.params.eventId);
      if (event.status === 'CLOSED') {
        throw new AppError(
          'Eventos encerrados não podem ter suas regras alteradas.',
          409,
          'EVENT_CLOSED'
        );
      }

      const updated = await req.prisma.event.update({
        where: { id: event.id },
        data: req.body,
      });

      return res.json({ event: updated });
    } catch (err) {
      return next(err);
    }
  }
);

/**
 * Dashboard em Tempo Real & Relatório Financeiro do Evento.
 */
router.get('/events/:eventId/dashboard', async (req, res, next) => {
  try {
    await loadAndAuthorizeEvent(req, req.params.eventId);
    const report = await getEventFinancialReport(req.prisma, req.params.eventId);
    return res.json({
      ...report,
      mpMockMode: env.MP_MOCK_MODE,
      frontendUrl: env.FRONTEND_URL,
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * Lista barracas e produtos do evento.
 */
router.get('/events/:eventId/stalls', async (req, res, next) => {
  try {
    await loadAndAuthorizeEvent(req, req.params.eventId);
    const stalls = await req.prisma.stall.findMany({
      where: { eventId: req.params.eventId },
      orderBy: { name: 'asc' },
      include: {
        products: {
          orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        },
        operators: {
          include: {
            user: {
              select: { id: true, name: true, email: true, active: true },
            },
          },
        },
      },
    });
    return res.json({ stalls });
  } catch (err) {
    return next(err);
  }
});

/**
 * Cria barraca no evento.
 */
router.post(
  '/events/:eventId/stalls',
  validate(stallSchema),
  async (req, res, next) => {
    try {
      const event = await loadAndAuthorizeEvent(req, req.params.eventId);
      if (event.status === 'CLOSED') {
        throw new AppError('Evento encerrado.', 409, 'EVENT_CLOSED');
      }

      const stall = await req.prisma.stall.create({
        data: {
          eventId: event.id,
          name: req.body.name,
          active: req.body.active,
        },
        include: { products: true },
      });

      return res.status(201).json({ stall });
    } catch (err) {
      return next(err);
    }
  }
);

/**
 * Atualiza barraca.
 */
router.patch('/stalls/:stallId', validate(updateStallSchema), async (req, res, next) => {
  try {
    const stall = await req.prisma.stall.findUnique({
      where: { id: req.params.stallId },
      include: { event: true },
    });
    if (!stall) {
      throw new AppError('Barraca não encontrada.', 404, 'STALL_NOT_FOUND');
    }
    assertEventAccess(req.user, stall.event);

    const updated = await req.prisma.stall.update({
      where: { id: stall.id },
      data: req.body,
      include: {
        products: {
          orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        },
      },
    });

    return res.json({ stall: updated });
  } catch (err) {
    return next(err);
  }
});

/**
 * Cria produto em uma barraca.
 */
router.post(
  '/stalls/:stallId/products',
  validate(productSchema),
  async (req, res, next) => {
    try {
      const stall = await req.prisma.stall.findUnique({
        where: { id: req.params.stallId },
        include: { event: true },
      });
      if (!stall) {
        throw new AppError('Barraca não encontrada.', 404, 'STALL_NOT_FOUND');
      }
      assertEventAccess(req.user, stall.event);

      const product = await req.prisma.product.create({
        data: {
          stallId: stall.id,
          name: req.body.name,
          priceCents: req.body.priceCents,
          color: req.body.color || null,
          icon: req.body.icon || null,
          active: req.body.active,
          sortOrder: req.body.sortOrder,
        },
      });

      return res.status(201).json({ product });
    } catch (err) {
      return next(err);
    }
  }
);

/**
 * Atualiza produto.
 */
router.patch(
  '/products/:productId',
  validate(updateProductSchema),
  async (req, res, next) => {
    try {
      const product = await req.prisma.product.findUnique({
        where: { id: req.params.productId },
        include: {
          stall: {
            include: { event: true },
          },
        },
      });
      if (!product) {
        throw new AppError('Produto não encontrado.', 404, 'PRODUCT_NOT_FOUND');
      }
      assertEventAccess(req.user, product.stall.event);

      const updated = await req.prisma.product.update({
        where: { id: product.id },
        data: req.body,
      });

      return res.json({ product: updated });
    } catch (err) {
      return next(err);
    }
  }
);

/**
 * Lista operadores (CASHIER e STALL_OPERATOR) do evento/organização.
 */
router.get('/events/:eventId/operators', async (req, res, next) => {
  try {
    const event = await loadAndAuthorizeEvent(req, req.params.eventId);

    const operators = await req.prisma.user.findMany({
      where: {
        organizationId: event.organizationId,
        role: { in: ['CASHIER', 'STALL_OPERATOR'] },
        OR: [{ eventId: event.id }, { eventId: null }],
      },
      orderBy: [{ role: 'asc' }, { name: 'asc' }],
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        active: true,
        eventId: true,
        createdAt: true,
        stallAssignments: {
          include: {
            stall: {
              select: { id: true, name: true, eventId: true },
            },
          },
        },
      },
    });

    return res.json({
      operators: operators.map((op) => ({
        id: op.id,
        name: op.name,
        email: op.email,
        role: op.role,
        active: op.active,
        eventId: op.eventId,
        createdAt: op.createdAt,
        stalls: op.stallAssignments
          .map((sa) => sa.stall)
          .filter((s) => s && s.eventId === event.id),
      })),
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * Cadastra Operador (CASHIER ou STALL_OPERATOR vinculado a barracas).
 */
router.post(
  '/events/:eventId/operators',
  validate(createOperatorSchema),
  async (req, res, next) => {
    try {
      const event = await loadAndAuthorizeEvent(req, req.params.eventId);
      const email = req.body.email.toLowerCase();

      const existing = await req.prisma.user.findUnique({ where: { email } });
      if (existing) {
        throw new AppError('Já existe um usuário com este e-mail.', 409, 'EMAIL_ALREADY_EXISTS');
      }

      if (req.body.role === 'STALL_OPERATOR' && req.body.stallIds.length === 0) {
        throw new AppError(
          'Vincule o operador de barraca a pelo menos uma barraca.',
          400,
          'STALL_REQUIRED'
        );
      }

      if (req.body.stallIds.length > 0) {
        const validStalls = await req.prisma.stall.findMany({
          where: {
            id: { in: req.body.stallIds },
            eventId: event.id,
          },
        });
        if (validStalls.length !== req.body.stallIds.length) {
          throw new AppError(
            'Uma ou mais barracas informadas não pertencem a este evento.',
            400,
            'INVALID_STALLS'
          );
        }
      }

      const passwordHash = await bcrypt.hash(req.body.password, 10);

      const operator = await req.prisma.user.create({
        data: {
          organizationId: event.organizationId,
          eventId: event.id,
          name: req.body.name,
          email,
          passwordHash,
          role: req.body.role,
          active: true,
          ...(req.body.role === 'STALL_OPERATOR' && req.body.stallIds.length > 0
            ? {
                stallAssignments: {
                  create: req.body.stallIds.map((stallId) => ({ stallId })),
                },
              }
            : {}),
        },
        include: {
          stallAssignments: {
            include: { stall: { select: { id: true, name: true } } },
          },
        },
      });

      return res.status(201).json({
        operator: {
          id: operator.id,
          name: operator.name,
          email: operator.email,
          role: operator.role,
          active: operator.active,
          stalls: operator.stallAssignments.map((sa) => sa.stall),
        },
      });
    } catch (err) {
      return next(err);
    }
  }
);

/**
 * Atualiza Operador (status ativo/inativo, senha, ou vínculo de barracas).
 */
router.patch(
  '/operators/:operatorId',
  validate(updateOperatorSchema),
  async (req, res, next) => {
    try {
      const targetUser = await req.prisma.user.findUnique({
        where: { id: req.params.operatorId },
      });

      if (!targetUser || !['CASHIER', 'STALL_OPERATOR'].includes(targetUser.role)) {
        throw new AppError('Operador não encontrado.', 404, 'OPERATOR_NOT_FOUND');
      }

      if (
        req.user.role !== 'SUPER_ADMIN' &&
        targetUser.organizationId !== req.user.organizationId
      ) {
        throw new AppError('Acesso negado a operador de outra organização.', 403, 'FORBIDDEN');
      }

      if (
        req.user.role !== 'SUPER_ADMIN' &&
        req.user.eventId &&
        targetUser.eventId !== req.user.eventId
      ) {
        throw new AppError('Acesso negado a operador de outro evento.', 403, 'EVENT_ISOLATION_VIOLATION');
      }

      const updateData = {};
      if (req.body.name !== undefined) updateData.name = req.body.name;
      if (req.body.active !== undefined) updateData.active = req.body.active;
      if (req.body.password) {
        updateData.passwordHash = await bcrypt.hash(req.body.password, 10);
      }

      const uniqueStallIds =
        req.body.stallIds !== undefined ? Array.from(new Set(req.body.stallIds)) : undefined;

      if (uniqueStallIds !== undefined && targetUser.role === 'STALL_OPERATOR') {
        if (uniqueStallIds.length > 0) {
          const validStalls = await req.prisma.stall.findMany({
            where: {
              id: { in: uniqueStallIds },
              ...(targetUser.eventId ? { eventId: targetUser.eventId } : {}),
              event: { organizationId: targetUser.organizationId },
            },
          });
          if (validStalls.length !== uniqueStallIds.length) {
            throw new AppError('Barraca inválida.', 400, 'INVALID_STALLS');
          }
        }
      }

      const updated = await req.prisma.$transaction(async (tx) => {
        if (uniqueStallIds !== undefined && targetUser.role === 'STALL_OPERATOR') {
          await tx.stallOperator.deleteMany({
            where: { userId: targetUser.id },
          });
          if (uniqueStallIds.length > 0) {
            await tx.stallOperator.createMany({
              data: uniqueStallIds.map((stallId) => ({
                userId: targetUser.id,
                stallId,
              })),
            });
          }
        }

        return tx.user.update({
          where: { id: targetUser.id },
          data: updateData,
          include: {
            stallAssignments: {
              include: { stall: { select: { id: true, name: true } } },
            },
          },
        });
      });

      return res.json({
        operator: {
          id: updated.id,
          name: updated.name,
          email: updated.email,
          role: updated.role,
          active: updated.active,
          stalls: updated.stallAssignments.map((sa) => sa.stall),
        },
      });
    } catch (err) {
      return next(err);
    }
  }
);

/**
 * Lista cartões QR Code do evento (com filtro opcional por batchCode ou busca, para impressão A4).
 */
router.get('/events/:eventId/cards', async (req, res, next) => {
  try {
    const event = await loadAndAuthorizeEvent(req, req.params.eventId);
    const batchCode = req.query.batchCode ? String(req.query.batchCode).trim() : undefined;
    const rawStatus = req.query.status ? String(req.query.status).trim().toUpperCase() : undefined;
    const status =
      rawStatus && ['ACTIVE', 'BLOCKED', 'DONATED'].includes(rawStatus)
        ? rawStatus
        : undefined;
    if (rawStatus && !status) {
      throw new AppError('Filtro de status inválido.', 400, 'INVALID_CARD_STATUS');
    }
    const limit = Math.min(1000, Math.max(1, Number(req.query.limit || 500)));

    const where = {
      eventId: event.id,
      ...(batchCode ? { batchCode } : {}),
      ...(status ? { status } : {}),
    };

    const [cards, batchesRaw] = await Promise.all([
      req.prisma.card.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { shortCode: 'asc' }],
        take: limit,
      }),
      req.prisma.card.findMany({
        where: { eventId: event.id },
        select: { batchCode: true },
        distinct: ['batchCode'],
      }),
    ]);

    const batches = batchesRaw
      .map((b) => b.batchCode)
      .filter(Boolean);

    return res.json({
      event: {
        id: event.id,
        name: event.name,
        organizationName: event.organization.name,
        allowRefunds: event.allowRefunds,
        residualDonationMessage: event.residualDonationMessage,
      },
      frontendUrl: env.FRONTEND_URL,
      batches,
      cards: cards.map((c) => ({
        id: c.id,
        shortCode: c.shortCode,
        publicToken: c.publicToken,
        qrUrl: `${env.FRONTEND_URL}/c/${c.publicToken}`,
        holderName: c.holderName,
        balanceCents: c.balanceCents,
        status: c.status,
        batchCode: c.batchCode,
        createdAt: c.createdAt,
      })),
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * Gerador de Lotes de Cartões QR Code (até 500 por lote, tokens criptograficamente seguros).
 */
router.post(
  '/events/:eventId/cards/batch',
  validate(generateBatchCardsSchema),
  async (req, res, next) => {
    try {
      const event = await loadAndAuthorizeEvent(req, req.params.eventId);
      if (event.status === 'CLOSED') {
        throw new AppError('Não é possível gerar cartões em um evento encerrado.', 409, 'EVENT_CLOSED');
      }

      const { quantity, prefix } = req.body;
      const batchCode =
        req.body.batchCode ||
        `LOTE-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${Math.floor(
          100 + Math.random() * 900
        )}`;

      const existingCards = await req.prisma.card.findMany({
        where: { eventId: event.id },
        select: { shortCode: true },
      });

      const usedShortCodes = new Set(existingCards.map((c) => c.shortCode));
      const usedTokens = new Set();
      const cardsToCreate = [];

      let attempts = 0;
      const maxAttempts = quantity * 30;

      while (cardsToCreate.length < quantity && attempts < maxAttempts) {
        attempts += 1;
        const shortCode = generateShortCode(prefix);
        if (usedShortCodes.has(shortCode)) continue;

        const publicToken = generatePublicToken();
        if (usedTokens.has(publicToken)) continue;

        usedShortCodes.add(shortCode);
        usedTokens.add(publicToken);

        cardsToCreate.push({
          eventId: event.id,
          publicToken,
          shortCode,
          batchCode,
          balanceCents: 0,
          status: 'ACTIVE',
        });
      }

      if (cardsToCreate.length < quantity) {
        throw new AppError(
          'Espaço de códigos curtos esgotado para este prefixo. Utilize outro prefixo (ex: KRM2).',
          409,
          'SHORTCODE_EXHAUSTED'
        );
      }

      await req.prisma.card.createMany({
        data: cardsToCreate,
      });

      const createdCards = await req.prisma.card.findMany({
        where: { eventId: event.id, batchCode },
        orderBy: { shortCode: 'asc' },
      });

      return res.status(201).json({
        batchCode,
        count: createdCards.length,
        frontendUrl: env.FRONTEND_URL,
        cards: createdCards.map((c) => ({
          id: c.id,
          shortCode: c.shortCode,
          publicToken: c.publicToken,
          qrUrl: `${env.FRONTEND_URL}/c/${c.publicToken}`,
          batchCode: c.batchCode,
          status: c.status,
          balanceCents: c.balanceCents,
        })),
      });
    } catch (err) {
      return next(err);
    }
  }
);

/**
 * Encerramento do Evento em duas etapas + conversão atômica de saldos residuais em RESIDUAL_DONATION.
 */
router.post(
  '/events/:eventId/close',
  validate(closeEventSchema),
  async (req, res, next) => {
    try {
      await loadAndAuthorizeEvent(req, req.params.eventId);

      const result = await closeEventAndConvertResiduals(req.prisma, {
        eventId: req.params.eventId,
        operatorId: req.user.id,
      });

      return res.json(result);
    } catch (err) {
      return next(err);
    }
  }
);

/**
 * Relatório Final de Prestação de Contas (JSON).
 */
router.get('/events/:eventId/report', async (req, res, next) => {
  try {
    await loadAndAuthorizeEvent(req, req.params.eventId);
    const report = await getEventFinancialReport(req.prisma, req.params.eventId);
    return res.json(report);
  } catch (err) {
    return next(err);
  }
});

/**
 * Consulta CNPJ via CNPJ.ws (com timeout, cache TTL, validação estrita e rate limit dedicado) para confirmação visual em /admin.
 */
router.get('/lookup/cnpj/:cnpj', lookupLimiter, async (req, res, next) => {
  try {
    const info = await lookupCnpj(req.params.cnpj);
    return res.json(info);
  } catch (err) {
    return next(err);
  }
});

/**
 * Consulta CEP via ViaCEP (fallback de onboarding para CPF) em /admin.
 */
router.get('/lookup/cep/:cep', lookupLimiter, async (req, res, next) => {
  try {
    const info = await lookupCep(req.params.cep);
    return res.json(info);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/admin/payment-setup
 * Onboarding zero-fricção em 1 etapa (CNPJ + Chave Pix ou CPF + CEP):
 * Hidrata dados via BrasilAPI/ViaCEP e provisiona Woovi + Asaas em paralelo de forma idempotente.
 */
router.post(
  '/payment-setup',
  validate(paymentSetupSchema),
  async (req, res, next) => {
    try {
      const organizationId = req.body.organizationId || req.user.organizationId;
      if (!organizationId) {
        throw new AppError('organizationId é obrigatório.', 400, 'ORGANIZATION_ID_REQUIRED');
      }
      assertOrgAccess(req.user, organizationId);

      const result = await onboardOrganizationReceivers(
        req.prisma,
        organizationId,
        req.body,
        { adminEmail: req.user.email, callerRole: req.user.role }
      );

      return res.json(result);
    } catch (err) {
      return next(err);
    }
  }
);

/**
 * Configuração Financeira da Organização (Woovi Pix + Asaas Subconta Cartão).
 */
router.get('/organizations/:orgId/payment-config', async (req, res, next) => {
  try {
    const { orgId } = req.params;
    assertOrgAccess(req.user, orgId);

    const org = await req.prisma.organization.findUnique({
      where: { id: orgId },
    });
    if (!org) {
      throw new AppError('Organização não encontrada.', 404, 'ORGANIZATION_NOT_FOUND');
    }

    return res.json({
      organization: {
        id: org.id,
        name: org.name,
        document: org.document,
        email: org.email || '',
        phone: org.phone || '',
        address: org.address || '',
        addressNumber: org.addressNumber || '',
        province: org.province || '',
        postalCode: org.postalCode || '',
        bankCode: org.bankCode || '',
        bankAgency: org.bankAgency || '',
        bankAccount: org.bankAccount || '',
        bankAccountDigit: org.bankAccountDigit || '',
        bankAccountType: org.bankAccountType || 'CONTA_CORRENTE',
        wooviSubaccountId: org.wooviSubaccountId || null,
        wooviPixKey: org.wooviPixKey || '',
        wooviPixKeyType: org.wooviPixKeyType || 'CNPJ',
        wooviActive: Boolean(org.wooviSubaccountId || org.wooviPixKey),
        asaasAccountId: org.asaasAccountId || null,
        asaasWalletId: org.asaasWalletId || null,
        asaasActive: Boolean(org.asaasWalletId),
        asaasKeyEncrypted: Boolean(org.asaasSubaccountApiKeyEncrypted),
        onboardingCompletedAt: org.onboardingCompletedAt || null,
      },
      gatewayMockMode: env.GATEWAY_MOCK_MODE,
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * Onboarding financeiro unificado: provisiona Woovi (Pix) + Subconta Asaas (Cartão).
 */
router.post(
  '/organizations/:orgId/payment-onboarding',
  validate(paymentOnboardingSchema),
  async (req, res, next) => {
    try {
      const { orgId } = req.params;
      assertOrgAccess(req.user, orgId);

      const result = await onboardOrganizationReceivers(
        req.prisma,
        orgId,
        req.body,
        { adminEmail: req.user.email, callerRole: req.user.role }
      );

      return res.json(result);
    } catch (err) {
      return next(err);
    }
  }
);

/**
 * Lista registros imutáveis de aceites legais (Termos CNPJ e Termos de Recarga de Participantes) da organização.
 */
router.get('/organizations/:orgId/legal-acceptances', async (req, res, next) => {
  try {
    const { orgId } = req.params;
    assertOrgAccess(req.user, orgId);

    const acceptances = await req.prisma.legalAcceptance.findMany({
      where: { organizationId: orgId },
      orderBy: { acceptedAt: 'desc' },
      take: 100,
    });

    return res.json({ acceptances });
  } catch (err) {
    return next(err);
  }
});

/**
 * Exportação CSV do Relatório de Prestação de Contas.
 */
router.get('/events/:eventId/report.csv', async (req, res, next) => {
  try {
    const event = await loadAndAuthorizeEvent(req, req.params.eventId);
    const report = await getEventFinancialReport(req.prisma, event.id);
    const csvContent = generateFinancialReportCsv(report);

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="prestacao-contas-${event.slug}.csv"`
    );
    return res.send(csvContent);
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
