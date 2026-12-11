'use strict';

require('dotenv').config();

function parseBoolean(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  return ['true', '1', 'yes', 'on'].includes(String(value).trim().toLowerCase());
}

const NODE_ENV = process.env.NODE_ENV || 'development';
const isProd = NODE_ENV === 'production';

// Compatibilidade retroativa: aceita GATEWAY_MOCK_MODE=true OU MP_MOCK_MODE=true
const rawGatewayMock =
  process.env.GATEWAY_MOCK_MODE !== undefined && process.env.GATEWAY_MOCK_MODE !== ''
    ? process.env.GATEWAY_MOCK_MODE
    : process.env.MP_MOCK_MODE;
const GATEWAY_MOCK_MODE = parseBoolean(rawGatewayMock, !isProd);

const env = {
  NODE_ENV,
  isProd,
  isTest: NODE_ENV === 'test',
  PORT: Number(process.env.PORT || 3000),
  FRONTEND_URL: (process.env.FRONTEND_URL || 'http://localhost:3006').replace(/\/+$/, ''),
  BACKEND_PUBLIC_URL: (
    process.env.BACKEND_PUBLIC_URL ||
    process.env.FRONTEND_URL ||
    'http://localhost:3006'
  ).replace(/\/+$/, ''),
  DATABASE_URL: process.env.DATABASE_URL || '',
  JWT_SECRET:
    process.env.JWT_SECRET ||
    (isProd ? '' : 'dev_only_cortexkerme_jwt_secret_change_in_production_2026'),
  JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN || '12h',
  TOKEN_ENCRYPTION_KEY:
    process.env.TOKEN_ENCRYPTION_KEY ||
    (isProd ? '' : '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'),

  // Modo Sandbox / Mock Híbrido (Woovi + Asaas)
  GATEWAY_MOCK_MODE,
  MP_MOCK_MODE: GATEWAY_MOCK_MODE,

  // --- Woovi / OpenPix (Pix D+0 com Split) ---
  WOOVI_API_BASE_URL: (process.env.WOOVI_API_BASE_URL || 'https://api.woovi.com').replace(
    /\/+$/,
    ''
  ),
  WOOVI_APP_ID: process.env.WOOVI_APP_ID || '',
  WOOVI_CORTEX_PIX_KEY: process.env.WOOVI_CORTEX_PIX_KEY || 'pix@cortextechnologia.com.br',
  WOOVI_WEBHOOK_SECRET:
    process.env.WOOVI_WEBHOOK_SECRET ||
    (isProd ? '' : 'dev_woovi_webhook_secret_cortexkerme_2026'),
  WOOVI_PIX_FEE_BPS: Number(process.env.WOOVI_PIX_FEE_BPS ?? 80), // 0,80%
  WOOVI_PIX_MIN_FEE_CENTS: Number(process.env.WOOVI_PIX_MIN_FEE_CENTS ?? 50), // R$ 0,50
  WOOVI_PIX_MAX_FEE_CENTS: Number(process.env.WOOVI_PIX_MAX_FEE_CENTS ?? 500), // R$ 5,00

  // --- Asaas (Cartão de Crédito com Split em Subconta White-Label) ---
  ASAAS_API_BASE_URL: (process.env.ASAAS_API_BASE_URL || 'https://api.asaas.com').replace(
    /\/+$/,
    ''
  ),
  ASAAS_API_KEY: process.env.ASAAS_API_KEY || '',
  ASAAS_CORTEX_WALLET_ID: process.env.ASAAS_CORTEX_WALLET_ID || 'cortex_wallet_master',
  ASAAS_WEBHOOK_TOKEN:
    process.env.ASAAS_WEBHOOK_TOKEN ||
    (isProd ? '' : 'dev_asaas_webhook_token_cortexkerme_2026'),
  ASAAS_CARD_FIXED_FEE_CENTS: Number(process.env.ASAAS_CARD_FIXED_FEE_CENTS ?? 49), // R$ 0,49
  ASAAS_CARD_PERCENT_BPS: Number(process.env.ASAAS_CARD_PERCENT_BPS ?? 299), // 2,99%

  // --- Legado Mercado Pago (mantido para compatibilidade) ---
  MP_CLIENT_ID: process.env.MP_CLIENT_ID || '',
  MP_CLIENT_SECRET: process.env.MP_CLIENT_SECRET || '',
  MP_REDIRECT_URI:
    process.env.MP_REDIRECT_URI ||
    `${(process.env.BACKEND_PUBLIC_URL || 'http://localhost:3006').replace(/\/+$/, '')}/api/mp/oauth/callback`,
  MP_WEBHOOK_SECRET:
    process.env.MP_WEBHOOK_SECRET ||
    (isProd ? '' : 'dev_mp_webhook_secret_cortexkerme_2026'),
  MP_API_BASE_URL: (process.env.MP_API_BASE_URL || 'https://api.mercadopago.com').replace(
    /\/+$/,
    ''
  ),
  MP_AUTH_BASE_URL: (
    process.env.MP_AUTH_BASE_URL || 'https://auth.mercadopago.com.br'
  ).replace(/\/+$/, ''),
};

const KNOWN_WEAK_SECRET_PATTERNS = [
  'dev_only_cortexkerme',
  'troque_por_um_segredo',
  'troque_por_uma_chave',
  'troque_esta_senha',
  'change_in_production',
  '0123456789abcdef0123456789abcdef',
  'dev_woovi_webhook_secret',
  'dev_asaas_webhook_token',
  'dev_mp_webhook_secret',
  'seu_app_id_woovi',
  'seu_segredo_webhook_woovi',
  'sua_api_key_master_asaas',
  'seu_token_webhook_asaas',
  'seu_wallet_id_cortex_asaas',
];

function isWeakOrPlaceholderSecret(value) {
  if (!value || typeof value !== 'string') return true;
  const lower = value.trim().toLowerCase();
  if (!lower) return true;
  if (/^(.)\1{15,}$/.test(lower)) return true;
  return KNOWN_WEAK_SECRET_PATTERNS.some((pattern) => lower.includes(pattern));
}

function isValidEncryptionKeyFormat(rawKey) {
  if (!rawKey || typeof rawKey !== 'string') return false;
  const trimmed = rawKey.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) return true;
  const base64Attempt = Buffer.from(trimmed, 'base64');
  if (
    base64Attempt.length === 32 &&
    base64Attempt.toString('base64').replace(/=+$/, '') === trimmed.replace(/=+$/, '')
  ) {
    return true;
  }
  return trimmed.length >= 32;
}

function assertProductionEnv(targetEnv = env) {
  const isProduction =
    Boolean(targetEnv.isProd) || String(targetEnv.NODE_ENV || '').trim() === 'production';
  if (!isProduction) return;

  // Fail-closed: modo mock NUNCA pode rodar em produção
  if (targetEnv.GATEWAY_MOCK_MODE || targetEnv.MP_MOCK_MODE) {
    throw new Error(
      'Configuração insegura bloqueada (fail-closed): GATEWAY_MOCK_MODE/MP_MOCK_MODE não pode estar ativo em NODE_ENV=production.'
    );
  }

  const missing = [];
  if (!targetEnv.DATABASE_URL) missing.push('DATABASE_URL');

  if (
    !targetEnv.JWT_SECRET ||
    targetEnv.JWT_SECRET.trim().length < 32 ||
    isWeakOrPlaceholderSecret(targetEnv.JWT_SECRET)
  ) {
    missing.push('JWT_SECRET (mínimo 32 caracteres aleatórios, sem valor padrão)');
  }

  if (
    !targetEnv.TOKEN_ENCRYPTION_KEY ||
    !isValidEncryptionKeyFormat(targetEnv.TOKEN_ENCRYPTION_KEY) ||
    isWeakOrPlaceholderSecret(targetEnv.TOKEN_ENCRYPTION_KEY)
  ) {
    missing.push('TOKEN_ENCRYPTION_KEY (64 caracteres hex / 32 bytes aleatórios)');
  }

  if (!targetEnv.WOOVI_APP_ID || isWeakOrPlaceholderSecret(targetEnv.WOOVI_APP_ID)) {
    missing.push('WOOVI_APP_ID');
  }
  if (
    !targetEnv.WOOVI_WEBHOOK_SECRET ||
    targetEnv.WOOVI_WEBHOOK_SECRET.trim().length < 16 ||
    isWeakOrPlaceholderSecret(targetEnv.WOOVI_WEBHOOK_SECRET)
  ) {
    missing.push('WOOVI_WEBHOOK_SECRET (mínimo 16 caracteres)');
  }
  if (!targetEnv.ASAAS_API_KEY || isWeakOrPlaceholderSecret(targetEnv.ASAAS_API_KEY)) {
    missing.push('ASAAS_API_KEY');
  }
  if (
    !targetEnv.ASAAS_WEBHOOK_TOKEN ||
    targetEnv.ASAAS_WEBHOOK_TOKEN.trim().length < 16 ||
    isWeakOrPlaceholderSecret(targetEnv.ASAAS_WEBHOOK_TOKEN)
  ) {
    missing.push('ASAAS_WEBHOOK_TOKEN (mínimo 16 caracteres)');
  }

  if (missing.length > 0) {
    throw new Error(
      `Variáveis de ambiente obrigatórias ausentes/inválidas em produção: ${missing.join(', ')}`
    );
  }
}

module.exports = {
  env,
  parseBoolean,
  assertProductionEnv,
  isWeakOrPlaceholderSecret,
};
