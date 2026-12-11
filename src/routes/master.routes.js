'use strict';

const express = require('express');
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const { AppError } = require('../lib/errors');
const { validate } = require('../middleware/validate');
const { authenticate, requireRoles } = require('../middleware/auth');
const { operatorLimiter } = require('../middleware/rateLimiter');
const { calculateFeeCents } = require('../services/ledgerService');

const router = express.Router();

router.use(authenticate, operatorLimiter, requireRoles('SUPER_ADMIN'));

const SAFE_ORG_SELECT = {
  id: true,
  name: true,
  document: true,
  email: true,
  phone: true,
  wooviSubaccountId: true,
  wooviPixKey: true,
  wooviPixKeyType: true,
  asaasAccountId: true,
  asaasWalletId: true,
  onboardingCompletedAt: true,
  mpUserId: true,
  createdAt: true,
};

const createOrgSchema = z.object({
  name: z.string().trim().min(2, 'Nome da organização é obrigatório.').max(140),
  document: z.string().trim().min(11, 'CNPJ/CPF inválido.').max(25),
  adminName: z.string().trim().min(2).max(120).optional(),
  adminEmail: z.string().trim().email().optional(),
  adminPassword: z.string().min(6).max(100).optional(),
});

const updateOrgSchema = z.object({
  name: z.string().trim().min(2).max(140).optional(),
  document: z.string().trim().min(11).max(25).optional(),
});

const createAdminSchema = z.object({
  name: z.string().trim().min(2, 'Nome é obrigatório.').max(120),
  email: z.string().trim().email('E-mail inválido.'),
  password: z.string().min(6, 'A senha deve ter pelo menos 6 caracteres.').max(100),
  eventId: z.string().uuid().nullable().optional(),
});

const createEventSchema = z.object({
  organizationId: z.string().uuid('Organização inválida.'),
  name: z.string().trim().min(3, 'Nome do evento é obrigatório.').max(160),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]+$/, 'Slug deve conter apenas letras minúsculas, números e hífens.')
    .min(3)
    .max(100),
  status: z.enum(['DRAFT', 'ACTIVE']).default('ACTIVE'),
  onlineFeePercent: z.number().int().min(0).max(5000).default(400),
  physicalFeePercent: z.number().int().min(0).max(5000).default(300),
  allowRefunds: z.boolean().default(false),
  minRechargeCents: z.number().int().min(100).max(100000).default(500),
  residualDonationMessage: z.string().trim().min(10).max(1000).optional(),
});

const updateEventSchema = z.object({
  name: z.string().trim().min(3).max(160).optional(),
  status: z.enum(['DRAFT', 'ACTIVE']).optional(),
  onlineFeePercent: z.number().int().min(0).max(5000).optional(),
  physicalFeePercent: z.number().int().min(0).max(5000).optional(),
  allowRefunds: z.boolean().optional(),
  minRechargeCents: z.number().int().min(100).max(100000).optional(),
  residualDonationMessage: z.string().trim().min(10).max(1000).optional(),
});

/**
 * Painel Financeiro Global Cortex Technologia (/master)
 */
router.get('/overview', async (req, res, next) => {
  try {
    const [organizations, events, transactions, approvedIntents] = await Promise.all([
      req.prisma.organization.findMany({
        orderBy: { createdAt: 'desc' },
        include: {
          _count: { select: { events: true, users: true } },
          users: {
            where: { role: 'EVENT_ADMIN' },
            select: { id: true, name: true, email: true, active: true },
          },
        },
      }),
      req.prisma.event.findMany({
        orderBy: { createdAt: 'desc' },
        include: {
          organization: {
            select: { id: true, name: true, document: true, mpUserId: true },
          },
          _count: { select: { cards: true, stalls: true } },
        },
      }),
      req.prisma.transaction.findMany({
        where: {
          type: {
            in: [
              'CREDIT_PIX',
              'CREDIT_ONLINE_CARD',
              'CREDIT_CASH',
              'CREDIT_POS_DEBIT',
              'CREDIT_POS_CREDIT',
              'DEBIT_SALE',
              'CHARGE_REVERSAL',
              'RESIDUAL_DONATION',
            ],
          },
        },
        select: {
          eventId: true,
          type: true,
          amountCents: true,
        },
      }),
      req.prisma.paymentIntent.findMany({
        where: { status: 'APPROVED' },
        select: {
          eventId: true,
          amountCents: true,
          applicationFeeCents: true,
        },
      }),
    ]);

    const txByEvent = new Map();
    for (const tx of transactions) {
      const stats = txByEvent.get(tx.eventId) || {
        onlineVolumeCents: 0,
        physicalVolumeCents: 0,
        netSalesCents: 0,
        residualDonationsCents: 0,
      };
      if (tx.type === 'CREDIT_PIX' || tx.type === 'CREDIT_ONLINE_CARD') {
        stats.onlineVolumeCents += tx.amountCents;
      } else if (
        tx.type === 'CREDIT_CASH' ||
        tx.type === 'CREDIT_POS_DEBIT' ||
        tx.type === 'CREDIT_POS_CREDIT'
      ) {
        stats.physicalVolumeCents += tx.amountCents;
      } else if (tx.type === 'DEBIT_SALE') {
        stats.netSalesCents += tx.amountCents;
      } else if (tx.type === 'CHARGE_REVERSAL') {
        stats.netSalesCents -= tx.amountCents;
      } else if (tx.type === 'RESIDUAL_DONATION') {
        stats.residualDonationsCents += tx.amountCents;
      }
      txByEvent.set(tx.eventId, stats);
    }

    const splitFeeByEvent = new Map();
    const intentsCountByEvent = new Map();
    for (const pi of approvedIntents) {
      splitFeeByEvent.set(
        pi.eventId,
        (splitFeeByEvent.get(pi.eventId) || 0) + (pi.applicationFeeCents || 0)
      );
      intentsCountByEvent.set(pi.eventId, (intentsCountByEvent.get(pi.eventId) || 0) + 1);
    }

    let globalOnlineVolumeCents = 0;
    let globalPhysicalVolumeCents = 0;
    let globalSplitReceivedCents = 0;
    let globalPhysicalToInvoiceCents = 0;

    const eventsBilling = events.map((ev) => {
      const st = txByEvent.get(ev.id) || {
        onlineVolumeCents: 0,
        physicalVolumeCents: 0,
        netSalesCents: 0,
        residualDonationsCents: 0,
      };

      const onlineSplitReceivedCents =
        (intentsCountByEvent.get(ev.id) || 0) > 0
          ? splitFeeByEvent.get(ev.id) || 0
          : calculateFeeCents(st.onlineVolumeCents, ev.onlineFeePercent);

      const physicalFeeToInvoiceCents = calculateFeeCents(
        st.physicalVolumeCents,
        ev.physicalFeePercent
      );

      globalOnlineVolumeCents += st.onlineVolumeCents;
      globalPhysicalVolumeCents += st.physicalVolumeCents;
      globalSplitReceivedCents += onlineSplitReceivedCents;
      globalPhysicalToInvoiceCents += physicalFeeToInvoiceCents;

      return {
        id: ev.id,
        name: ev.name,
        slug: ev.slug,
        status: ev.status,
        organizationId: ev.organizationId,
        organizationName: ev.organization.name,
        organizationDocument: ev.organization.document,
        mpConnected: Boolean(ev.organization.mpUserId),
        onlineFeePercent: ev.onlineFeePercent,
        physicalFeePercent: ev.physicalFeePercent,
        allowRefunds: ev.allowRefunds,
        minRechargeCents: ev.minRechargeCents,
        residualDonationMessage: ev.residualDonationMessage,
        cardsCount: ev._count.cards,
        stallsCount: ev._count.stalls,
        onlineVolumeCents: st.onlineVolumeCents,
        physicalVolumeCents: st.physicalVolumeCents,
        totalVolumeCents: st.onlineVolumeCents + st.physicalVolumeCents,
        onlineSplitReceivedCents,
        physicalFeeToInvoiceCents,
        totalCortexRevenueCents: onlineSplitReceivedCents + physicalFeeToInvoiceCents,
        closedAt: ev.closedAt,
        createdAt: ev.createdAt,
      };
    });

    return res.json({
      totals: {
        organizationsCount: organizations.length,
        eventsCount: events.length,
        globalOnlineVolumeCents,
        globalPhysicalVolumeCents,
        globalTotalVolumeCents: globalOnlineVolumeCents + globalPhysicalVolumeCents,
        globalSplitReceivedCents,
        globalPhysicalToInvoiceCents,
        globalTotalCortexRevenueCents: globalSplitReceivedCents + globalPhysicalToInvoiceCents,
      },
      organizations: organizations.map((o) => ({
        id: o.id,
        name: o.name,
        document: o.document,
        mpConnected: Boolean(o.mpUserId),
        mpUserId: o.mpUserId,
        eventsCount: o._count.events,
        usersCount: o._count.users,
        admins: o.users,
        createdAt: o.createdAt,
      })),
      events: eventsBilling,
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/organizations', validate(createOrgSchema), async (req, res, next) => {
  try {
    const { name, document, adminName, adminEmail, adminPassword } = req.body;

    if (adminEmail) {
      const existingUser = await req.prisma.user.findUnique({
        where: { email: adminEmail.toLowerCase() },
      });
      if (existingUser) {
        throw new AppError('Já existe um usuário com este e-mail.', 409, 'EMAIL_ALREADY_EXISTS');
      }
    }

    const passwordHash =
      adminEmail && adminPassword ? await bcrypt.hash(adminPassword, 10) : null;

    const org = await req.prisma.$transaction(async (tx) => {
      const createdOrg = await tx.organization.create({
        data: { name, document },
        select: SAFE_ORG_SELECT,
      });

      if (adminEmail && passwordHash) {
        await tx.user.create({
          data: {
            organizationId: createdOrg.id,
            name: adminName || `Admin ${name}`,
            email: adminEmail.toLowerCase(),
            passwordHash,
            role: 'EVENT_ADMIN',
            active: true,
          },
        });
      }

      return createdOrg;
    });

    return res.status(201).json({ organization: org });
  } catch (err) {
    return next(err);
  }
});

router.patch('/organizations/:orgId', validate(updateOrgSchema), async (req, res, next) => {
  try {
    const org = await req.prisma.organization.update({
      where: { id: req.params.orgId },
      data: req.body,
      select: SAFE_ORG_SELECT,
    });
    return res.json({ organization: org });
  } catch (err) {
    return next(err);
  }
});

router.post(
  '/organizations/:orgId/admins',
  validate(createAdminSchema),
  async (req, res, next) => {
    try {
      const org = await req.prisma.organization.findUnique({
        where: { id: req.params.orgId },
      });
      if (!org) {
        throw new AppError('Organização não encontrada.', 404, 'ORGANIZATION_NOT_FOUND');
      }

      if (req.body.eventId) {
        const targetEvent = await req.prisma.event.findFirst({
          where: { id: req.body.eventId, organizationId: org.id },
          select: { id: true },
        });
        if (!targetEvent) {
          throw new AppError(
            'Evento informado não pertence a esta organização.',
            400,
            'INVALID_EVENT_FOR_ORG'
          );
        }
      }

      const email = req.body.email.toLowerCase();
      const exists = await req.prisma.user.findUnique({ where: { email } });
      if (exists) {
        throw new AppError('Já existe um usuário com este e-mail.', 409, 'EMAIL_ALREADY_EXISTS');
      }

      const passwordHash = await bcrypt.hash(req.body.password, 10);
      const user = await req.prisma.user.create({
        data: {
          organizationId: org.id,
          eventId: req.body.eventId || null,
          name: req.body.name,
          email,
          passwordHash,
          role: 'EVENT_ADMIN',
          active: true,
        },
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          organizationId: true,
          active: true,
        },
      });

      return res.status(201).json({ user });
    } catch (err) {
      return next(err);
    }
  }
);

router.post('/events', validate(createEventSchema), async (req, res, next) => {
  try {
    const org = await req.prisma.organization.findUnique({
      where: { id: req.body.organizationId },
    });
    if (!org) {
      throw new AppError('Organização não encontrada.', 404, 'ORGANIZATION_NOT_FOUND');
    }

    const existingSlug = await req.prisma.event.findUnique({
      where: { slug: req.body.slug },
    });
    if (existingSlug) {
      throw new AppError('Já existe um evento com este slug.', 409, 'SLUG_ALREADY_EXISTS');
    }

    const event = await req.prisma.event.create({
      data: {
        organizationId: req.body.organizationId,
        name: req.body.name,
        slug: req.body.slug,
        status: req.body.status,
        onlineFeePercent: req.body.onlineFeePercent,
        physicalFeePercent: req.body.physicalFeePercent,
        allowRefunds: req.body.allowRefunds,
        minRechargeCents: req.body.minRechargeCents,
        ...(req.body.residualDonationMessage
          ? { residualDonationMessage: req.body.residualDonationMessage }
          : {}),
      },
    });

    return res.status(201).json({ event });
  } catch (err) {
    return next(err);
  }
});

router.patch('/events/:eventId', validate(updateEventSchema), async (req, res, next) => {
  try {
    const existing = await req.prisma.event.findUnique({
      where: { id: req.params.eventId },
    });
    if (!existing) {
      throw new AppError('Evento não encontrado.', 404, 'EVENT_NOT_FOUND');
    }
    if (existing.status === 'CLOSED' && req.body.status && req.body.status !== 'CLOSED') {
      throw new AppError(
        'Não é possível reabrir um evento já encerrado com doação residual processada.',
        409,
        'EVENT_CLOSED_IMMUTABLE'
      );
    }

    const event = await req.prisma.event.update({
      where: { id: req.params.eventId },
      data: req.body,
    });

    return res.json({ event });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
