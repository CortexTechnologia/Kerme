'use strict';

const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const { env } = require('../config/env');
const { AppError } = require('../lib/errors');
const { validate } = require('../middleware/validate');
const {
  loginLimiter,
  registerLimiter,
  publicLookupLimiter,
} = require('../middleware/rateLimiter');
const { signAccessToken, authenticate } = require('../middleware/auth');
const {
  digitsOnly,
  isValidCnpj,
  assertStrictDocumentInput,
  lookupCnpj,
} = require('../services/documentLookupService');
const {
  assertTermsAccepted,
  recordLegalAcceptance,
} = require('../services/legalTermsService');

const router = express.Router();

const loginSchema = z
  .object({
    email: z.string().trim().email('Informe um e-mail válido.').max(160),
    password: z.string().min(1, 'Informe a senha.').max(100),
  })
  .strict();

const registerSchema = z
  .object({
    cnpj: z
      .string()
      .trim()
      .min(14, 'CNPJ obrigatório (14 dígitos).')
      .max(20, 'CNPJ inválido.'),
    organizationName: z
      .string()
      .trim()
      .min(2, 'Informe a Razão Social ou nome da instituição.')
      .max(140, 'Nome da organização muito longo.'),
    name: z
      .string()
      .trim()
      .min(2, 'Informe o nome completo do responsável.')
      .max(120, 'Nome do responsável muito longo.'),
    email: z
      .string()
      .trim()
      .email('Informe um e-mail corporativo ou institucional válido.')
      .max(160),
    phone: z
      .string()
      .trim()
      .max(25)
      .optional()
      .refine(
        (val) => {
          if (!val) return true;
          const d = digitsOnly(val);
          return d.length >= 10 && d.length <= 13;
        },
        { message: 'Informe um telefone/WhatsApp válido com DDD.' }
      ),
    eventName: z
      .string()
      .trim()
      .max(140, 'Nome do evento muito longo.')
      .optional()
      .refine((val) => !val || val.length >= 3, {
        message: 'Nome do primeiro evento deve ter pelo menos 3 caracteres.',
      }),
    password: z
      .string()
      .min(8, 'A senha deve ter no mínimo 8 caracteres.')
      .max(100, 'A senha deve ter no máximo 100 caracteres.')
      .regex(/[A-Z]/, 'A senha deve conter pelo menos 1 letra maiúscula.')
      .regex(/[a-z]/, 'A senha deve conter pelo menos 1 letra minúscula.')
      .regex(/\d/, 'A senha deve conter pelo menos 1 número.'),
    acceptedTerms: z.literal(true, {
      errorMap: () => ({
        message: 'É obrigatório ler e aceitar os Termos de Uso, Split e Regras de Saque para criar a conta.',
      }),
    }),
    termsVersion: z.string().trim().min(1).max(40).optional(),
  })
  .strict();

function formatCnpj(rawDigits) {
  const d = digitsOnly(rawDigits);
  if (d.length !== 14) return d;
  return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12, 14)}`;
}

function buildInitialEventSlug(baseName) {
  const normalized = String(baseName || 'evento')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const suffix = crypto.randomBytes(3).toString('hex');
  return `${normalized || 'evento'}-${suffix}`;
}

function serializeUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    organizationId: user.organizationId,
    eventId: user.eventId,
    organization: user.organization || null,
    stalls: Array.isArray(user.stallAssignments)
      ? user.stallAssignments.map((sa) => sa.stall).filter(Boolean)
      : [],
  };
}

/**
 * GET /api/auth/lookup/cnpj/:cnpj
 * Consulta pública com rate limit estrito para auto-preencher Razão Social no cadastro.
 * Retorna apenas campos públicos não sensíveis (nunca telefone/e-mail/endereço pessoal).
 */
router.get('/lookup/cnpj/:cnpj', publicLookupLimiter, async (req, res, next) => {
  try {
    const info = await lookupCnpj(req.params.cnpj);
    return res.json({
      cnpj: info.cnpj,
      formattedCnpj: formatCnpj(info.cnpj),
      razaoSocial: info.razaoSocial,
      nomeFantasia: info.nomeFantasia,
      situacaoCadastral: info.situacaoCadastral,
      porte: info.porte,
      naturezaJuridica: info.naturezaJuridica,
      atividadePrincipal: info.atividadePrincipal,
      city: info.city,
      uf: info.uf,
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/auth/register
 * Auto-cadastro de novos clientes/organizações obrigatoriamente com CNPJ válido.
 * Cria Organização + Administrador (EVENT_ADMIN) + Evento inicial em transação atômica.
 */
router.post('/register', registerLimiter, validate(registerSchema), async (req, res, next) => {
  try {
    // 0) Validação obrigatória da versão vigente do Termo do Organizador (CNPJ)
    assertTermsAccepted(
      {
        acceptedTerms: req.body.acceptedTerms,
        termsVersion: req.body.termsVersion,
      },
      'INSTITUTION_TERMS'
    );

    // 1) Validação estrita do CNPJ (formato + dígitos verificadores; bloqueia CPF e traversal)
    assertStrictDocumentInput(req.body.cnpj, 'CNPJ');
    const cleanCnpj = digitsOnly(req.body.cnpj);
    if (!isValidCnpj(cleanCnpj)) {
      throw new AppError(
        'CNPJ inválido. O cadastro de novos clientes exige um CNPJ válido de 14 dígitos.',
        400,
        'INVALID_CNPJ'
      );
    }

    const formattedCnpj = formatCnpj(cleanCnpj);
    const email = req.body.email.toLowerCase();
    const cleanPhone = req.body.phone ? digitsOnly(req.body.phone) : null;

    // 2) Verificação de unicidade (e-mail e CNPJ) com mensagem unificada anti-enumeração
    const [existingUser, existingOrg] = await Promise.all([
      req.prisma.user.findUnique({ where: { email }, select: { id: true } }),
      req.prisma.organization.findFirst({
        where: { document: { in: [cleanCnpj, formattedCnpj] } },
        select: { id: true },
      }),
    ]);

    if (existingUser || existingOrg) {
      throw new AppError(
        'Não foi possível concluir o cadastro com os dados informados. Verifique se o e-mail ou CNPJ já possui conta cadastrada.',
        409,
        'REGISTRATION_CONFLICT'
      );
    }

    const bcryptRounds = env.isTest ? 4 : 12;
    const passwordHash = await bcrypt.hash(req.body.password, bcryptRounds);
    const initialEventName =
      req.body.eventName && req.body.eventName.trim().length >= 3
        ? req.body.eventName.trim()
        : `Evento ${req.body.organizationName}`.slice(0, 140);
    const slug = buildInitialEventSlug(initialEventName);

    // 3) Criação atômica multi-tenant + gravação imutável do aceite legal (SHA-256 + IP + User-Agent)
    const { createdOrg, createdUser, createdEvent, acceptance } = await req.prisma.$transaction(
      async (tx) => {
        const org = await tx.organization.create({
          data: {
            name: req.body.organizationName,
            document: formattedCnpj,
            email,
            phone: cleanPhone,
          },
          select: {
            id: true,
            name: true,
            document: true,
            mpUserId: true,
          },
        });

        const user = await tx.user.create({
          data: {
            organizationId: org.id,
            eventId: null,
            name: req.body.name,
            email,
            passwordHash,
            role: 'EVENT_ADMIN',
            active: true,
          },
        });

        const event = await tx.event.create({
          data: {
            organizationId: org.id,
            name: initialEventName,
            slug,
            status: 'ACTIVE',
            onlineFeePercent: 400,
            physicalFeePercent: 300,
            allowRefunds: false,
            minRechargeCents: 500,
          },
          select: {
            id: true,
            name: true,
            slug: true,
            status: true,
          },
        });

        const legalRecord = await recordLegalAcceptance(tx, {
          documentType: 'INSTITUTION_TERMS',
          organizationId: org.id,
          userId: user.id,
          eventId: event.id,
          signerName: req.body.name,
          signerDocument: formattedCnpj,
          signerEmail: email,
          ipAddress: req.ip,
          userAgent: req.headers['user-agent'],
          metadataJson: {
            organizationName: req.body.organizationName,
            initialEventName,
            onlineFeePercent: 400,
            physicalFeePercent: 300,
            gateways: ['WOOVI', 'ASAAS'],
          },
        });

        return {
          createdOrg: org,
          createdUser: user,
          createdEvent: event,
          acceptance: legalRecord,
        };
      }
    );

    const hydratedUser = {
      ...createdUser,
      organization: createdOrg,
      stallAssignments: [],
    };
    const token = signAccessToken(hydratedUser);

    return res.status(201).json({
      token,
      user: serializeUser(hydratedUser),
      event: createdEvent,
      legalAcceptance: {
        id: acceptance.id,
        documentType: acceptance.documentType,
        documentVersion: acceptance.documentVersion,
        documentHashSha256: acceptance.documentHashSha256,
        acceptedAt: acceptance.acceptedAt,
      },
      config: {
        frontendUrl: env.FRONTEND_URL,
        mpMockMode: env.MP_MOCK_MODE,
      },
    });
  } catch (err) {
    if (err && err.code === 'P2002') {
      return next(
        new AppError(
          'Não foi possível concluir o cadastro com os dados informados. Verifique se o e-mail ou CNPJ já possui conta cadastrada.',
          409,
          'REGISTRATION_CONFLICT'
        )
      );
    }
    return next(err);
  }
});

router.post('/login', loginLimiter, validate(loginSchema), async (req, res, next) => {
  try {
    const email = req.body.email.toLowerCase();
    const user = await req.prisma.user.findUnique({
      where: { email },
      include: {
        organization: {
          select: {
            id: true,
            name: true,
            document: true,
            mpUserId: true,
          },
        },
        stallAssignments: {
          include: { stall: true },
        },
      },
    });

    if (!user || !user.active) {
      throw new AppError('Credenciais inválidas ou usuário inativo.', 401, 'INVALID_CREDENTIALS');
    }

    const passwordValid = await bcrypt.compare(req.body.password, user.passwordHash);
    if (!passwordValid) {
      throw new AppError('Credenciais inválidas ou usuário inativo.', 401, 'INVALID_CREDENTIALS');
    }

    const token = signAccessToken(user);

    return res.json({
      token,
      user: serializeUser(user),
      config: {
        frontendUrl: env.FRONTEND_URL,
        mpMockMode: env.MP_MOCK_MODE,
      },
    });
  } catch (err) {
    return next(err);
  }
});

router.get('/me', authenticate, (req, res) => {
  return res.json({
    user: serializeUser(req.user),
    config: {
      frontendUrl: env.FRONTEND_URL,
      mpMockMode: env.MP_MOCK_MODE,
    },
  });
});

module.exports = router;
