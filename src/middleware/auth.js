'use strict';

const jwt = require('jsonwebtoken');
const { env } = require('../config/env');
const { AppError } = require('../lib/errors');

function signAccessToken(user) {
  return jwt.sign(
    {
      sub: user.id,
      role: user.role,
      organizationId: user.organizationId || null,
      eventId: user.eventId || null,
    },
    env.JWT_SECRET,
    { expiresIn: env.JWT_EXPIRES_IN }
  );
}

/**
 * Autentica JWT e valida no banco se o usuário existe e está ativo.
 */
async function authenticate(req, _res, next) {
  try {
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Bearer ')) {
      throw new AppError('Token de autenticação ausente.', 401, 'UNAUTHORIZED');
    }

    const token = authHeader.slice(7).trim();
    if (!token) {
      throw new AppError('Token de autenticação inválido.', 401, 'UNAUTHORIZED');
    }

    let payload;
    try {
      payload = jwt.verify(token, env.JWT_SECRET);
    } catch (_err) {
      throw new AppError('Sessão expirada ou token inválido.', 401, 'INVALID_TOKEN');
    }

    const user = await req.prisma.user.findUnique({
      where: { id: payload.sub },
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
          include: {
            stall: true,
          },
        },
      },
    });

    if (!user || !user.active) {
      throw new AppError(
        'Usuário inativo ou não encontrado.',
        401,
        'USER_INACTIVE_OR_NOT_FOUND'
      );
    }

    req.user = user;
    return next();
  } catch (err) {
    return next(err);
  }
}

/**
 * Restringe acesso por perfil RBAC.
 */
function requireRoles(...allowedRoles) {
  return (req, _res, next) => {
    if (!req.user) {
      return next(new AppError('Não autenticado.', 401, 'UNAUTHORIZED'));
    }
    if (!allowedRoles.includes(req.user.role)) {
      return next(
        new AppError(
          'Acesso negado para o seu perfil de usuário.',
          403,
          'FORBIDDEN'
        )
      );
    }
    return next();
  };
}

/**
 * Valida isolamento Multi-Tenant por organização.
 */
function assertOrgAccess(user, organizationId) {
  if (!user) {
    throw new AppError('Não autenticado.', 401, 'UNAUTHORIZED');
  }
  if (user.role === 'SUPER_ADMIN') {
    return;
  }
  if (!user.organizationId || user.organizationId !== organizationId) {
    throw new AppError(
      'Acesso negado a recursos de outra organização.',
      403,
      'TENANT_ISOLATION_VIOLATION'
    );
  }
}

/**
 * Valida isolamento Multi-Tenant por evento (organizationId + eventId opcional do operador).
 */
function assertEventAccess(user, event) {
  if (!event) {
    throw new AppError('Evento não encontrado.', 404, 'EVENT_NOT_FOUND');
  }
  assertOrgAccess(user, event.organizationId);

  if (user.role !== 'SUPER_ADMIN') {
    if (user.eventId && user.eventId !== event.id) {
      throw new AppError(
        'Usuário não vinculado a este evento.',
        403,
        'EVENT_ISOLATION_VIOLATION'
      );
    }
  }
}

module.exports = {
  signAccessToken,
  authenticate,
  requireRoles,
  assertOrgAccess,
  assertEventAccess,
};
