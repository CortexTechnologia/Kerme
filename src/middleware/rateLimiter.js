'use strict';

const rateLimit = require('express-rate-limit');
const { env } = require('../config/env');

function buildLimiter({ windowMs, max, code, message, keyGenerator }) {
  return rateLimit({
    windowMs,
    max: env.isTest ? max * 100 : max,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator,
    handler: (_req, res) => {
      res.status(429).json({
        error: {
          code,
          message,
        },
      });
    },
  });
}

// Restritivo para tentativas de login (proteção contra brute force)
const loginLimiter = buildLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  code: 'RATE_LIMIT_LOGIN',
  message: 'Muitas tentativas de login. Aguarde alguns minutos antes de tentar novamente.',
});

// Restritivo para auto-cadastro público de novos clientes (anti-spam / anti-enumeração)
const registerLimiter = buildLimiter({
  windowMs: 15 * 60 * 1000,
  max: 5,
  code: 'RATE_LIMIT_REGISTER',
  message: 'Muitas tentativas de cadastro a partir deste endereço. Aguarde alguns minutos.',
});

// Restritivo para consulta pública de CNPJ na tela de cadastro (protege cota de 3 req/min da CNPJ.ws)
const publicLookupLimiter = buildLimiter({
  windowMs: 60 * 1000,
  max: 10,
  code: 'RATE_LIMIT_PUBLIC_LOOKUP',
  message: 'Limite de consultas de CNPJ atingido. Aguarde um minuto.',
});

// Restritivo para geração de cobranças Pix públicas
const pixCreationLimiter = buildLimiter({
  windowMs: 5 * 60 * 1000,
  max: 25,
  code: 'RATE_LIMIT_PIX',
  message: 'Limite temporário de geração de Pix atingido. Aguarde um instante.',
});

// Moderado para leitura pública de cartões e polling do Pix (considerando CGNAT 4G/5G em eventos)
const publicReadLimiter = buildLimiter({
  windowMs: 60 * 1000,
  max: 240,
  code: 'RATE_LIMIT_PUBLIC',
  message: 'Muitas consultas simultâneas. Tente novamente em alguns segundos.',
});

// Generoso para operadores autenticados (barracas e caixas sob mesmo IP Wi-Fi da quermesse)
// Deve rodar APÓS authenticate para chavear por req.user.id verificado (nunca por header Bearer cru)
const operatorLimiter = buildLimiter({
  windowMs: 60 * 1000,
  max: 1200,
  code: 'RATE_LIMIT_OPERATOR',
  message: 'Limite de requisições excedido.',
  keyGenerator: (req) => {
    if (req.user && req.user.id) {
      return `user:${req.user.id}`;
    }
    return req.ip;
  },
});

// Restritivo para consultas externas (BrasilAPI / ViaCEP) em /api/admin/lookup/*
const lookupLimiter = buildLimiter({
  windowMs: 60 * 1000,
  max: 30,
  code: 'RATE_LIMIT_LOOKUP',
  message: 'Limite de consultas de CNPJ/CEP atingido. Aguarde um minuto.',
  keyGenerator: (req) => {
    if (req.user && req.user.id) {
      return `lookup:${req.user.id}`;
    }
    return req.ip;
  },
});

// Webhooks de gateways (Woovi / Asaas / Mercado Pago)
const webhookLimiter = buildLimiter({
  windowMs: 60 * 1000,
  max: 600,
  code: 'RATE_LIMIT_WEBHOOK',
  message: 'Webhook rate limit exceeded.',
});

module.exports = {
  loginLimiter,
  registerLimiter,
  publicLookupLimiter,
  pixCreationLimiter,
  publicReadLimiter,
  operatorLimiter,
  lookupLimiter,
  webhookLimiter,
};
