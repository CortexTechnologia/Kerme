'use strict';

const express = require('express');
const { webhookLimiter } = require('../middleware/rateLimiter');
const { processMercadoPagoWebhook } = require('../services/mercadoPagoService');
const { handleGatewayWebhook } = require('../services/payments/paymentOrchestrator');

const router = express.Router();

/**
 * POST /api/webhooks/woovi
 * Valida HMAC/token Woovi com timingSafeEqual, consulta GET /api/v1/charge/:id e credita creditAmountCents uma única vez.
 */
router.post('/woovi', webhookLimiter, async (req, res, next) => {
  try {
    const result = await handleGatewayWebhook(req.prisma, 'WOOVI', {
      headers: req.headers,
      rawBody: req.rawBody,
      body: req.body,
    });
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/webhooks/asaas
 * Valida asaas-access-token com timingSafeEqual, consulta GET /v3/payments/:id e credita creditAmountCents uma única vez.
 */
router.post('/asaas', webhookLimiter, async (req, res, next) => {
  try {
    const result = await handleGatewayWebhook(req.prisma, 'ASAAS', {
      headers: req.headers,
      rawBody: req.rawBody,
      body: req.body,
    });
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/webhooks/mercadopago (legado)
 */
router.post('/mercadopago', webhookLimiter, async (req, res, next) => {
  try {
    const result = await processMercadoPagoWebhook(req.prisma, {
      headers: req.headers,
      query: req.query,
      body: req.body,
    });
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
