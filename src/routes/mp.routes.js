'use strict';

const express = require('express');
const { env } = require('../config/env');
const { AppError } = require('../lib/errors');
const {
  authenticate,
  requireRoles,
  assertOrgAccess,
} = require('../middleware/auth');
const { operatorLimiter, webhookLimiter } = require('../middleware/rateLimiter');
const {
  buildOAuthAuthorizationUrl,
  handleOAuthCallback,
} = require('../services/mercadoPagoService');

const router = express.Router();

/**
 * GET /api/mp/oauth/authorize?organizationId=...
 * Inicia fluxo OAuth do Mercado Pago para conectar a conta da instituição.
 */
router.get(
  '/oauth/authorize',
  authenticate,
  operatorLimiter,
  requireRoles('EVENT_ADMIN', 'SUPER_ADMIN'),
  async (req, res, next) => {
    try {
      const organizationId = String(
        req.query.organizationId || req.user.organizationId || ''
      ).trim();

      if (!organizationId) {
        throw new AppError('organizationId é obrigatório.', 400, 'ORGANIZATION_ID_REQUIRED');
      }

      assertOrgAccess(req.user, organizationId);

      const result = buildOAuthAuthorizationUrl({
        organizationId,
        userId: req.user.id,
      });

      return res.json(result);
    } catch (err) {
      return next(err);
    }
  }
);

/**
 * GET /api/mp/oauth/callback?code=...&state=...
 * Callback público redirecionado pelo Mercado Pago após autorização do organizador.
 */
router.get('/oauth/callback', webhookLimiter, async (req, res, next) => {
  try {
    const code = String(req.query.code || '').trim();
    const state = String(req.query.state || '').trim();

    const updatedOrg = await handleOAuthCallback(req.prisma, {
      code,
      state,
    });

    if (req.headers.accept && req.headers.accept.includes('application/json') && !req.headers.accept.includes('text/html')) {
      return res.json({
        connected: true,
        organization: updatedOrg,
      });
    }

    return res.redirect(
      `${env.FRONTEND_URL}/admin?mp_oauth=success&org=${encodeURIComponent(updatedOrg.id)}`
    );
  } catch (err) {
    if (req.headers.accept && req.headers.accept.includes('text/html')) {
      const msg = encodeURIComponent(err.message || 'Falha ao conectar Mercado Pago');
      return res.redirect(`${env.FRONTEND_URL}/admin?mp_oauth=error&message=${msg}`);
    }
    return next(err);
  }
});

/**
 * DELETE /api/mp/oauth/disconnect/:organizationId
 */
router.delete(
  '/oauth/disconnect/:organizationId',
  authenticate,
  operatorLimiter,
  requireRoles('EVENT_ADMIN', 'SUPER_ADMIN'),
  async (req, res, next) => {
    try {
      const { organizationId } = req.params;
      assertOrgAccess(req.user, organizationId);

      await req.prisma.organization.update({
        where: { id: organizationId },
        data: {
          mpUserId: null,
          mpAccessTokenEnc: null,
          mpRefreshTokenEnc: null,
          mpTokenExpiresAt: null,
        },
      });

      return res.json({ disconnected: true });
    } catch (err) {
      return next(err);
    }
  }
);

module.exports = router;
