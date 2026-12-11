'use strict';

const crypto = require('crypto');
const { env } = require('../config/env');

/**
 * Normaliza a chave TOKEN_ENCRYPTION_KEY para um Buffer de exatos 32 bytes (256 bits).
 * Aceita 64 caracteres hexadecimais, Base64 de 32 bytes ou passphrase de >= 32 caracteres.
 */
function resolveAesKey(rawKey = env.TOKEN_ENCRYPTION_KEY) {
  if (!rawKey || typeof rawKey !== 'string') {
    throw new Error('TOKEN_ENCRYPTION_KEY não configurada.');
  }
  const trimmed = rawKey.trim();

  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }

  const base64Attempt = Buffer.from(trimmed, 'base64');
  if (base64Attempt.length === 32 && base64Attempt.toString('base64').replace(/=+$/, '') === trimmed.replace(/=+$/, '')) {
    return base64Attempt;
  }

  if (trimmed.length >= 32) {
    return crypto.createHash('sha256').update(trimmed, 'utf8').digest();
  }

  throw new Error(
    'TOKEN_ENCRYPTION_KEY inválida: forneça 64 caracteres hexadecimais (32 bytes).'
  );
}

/**
 * Criptografa string sensível usando AES-256-GCM.
 * Formato retornado: `<iv_hex>:<authTag_hex>:<ciphertext_hex>`
 */
function encryptToken(plaintext, customKey) {
  if (!plaintext || typeof plaintext !== 'string') {
    throw new Error('Texto para criptografia inválido.');
  }
  const key = resolveAesKey(customKey);
  const iv = crypto.randomBytes(12); // 96 bits recomendados pelo NIST para GCM
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);

  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

/**
 * Descriptografa payload gerado por encryptToken usando AES-256-GCM.
 */
function decryptToken(payload, customKey) {
  if (!payload || typeof payload !== 'string') {
    throw new Error('Payload criptografado ausente ou inválido.');
  }
  const parts = payload.split(':');
  if (parts.length !== 3) {
    throw new Error('Formato de token criptografado inválido.');
  }

  const [ivHex, authTagHex, encryptedHex] = parts;
  const iv = Buffer.from(ivHex, 'hex');
  const authTag = Buffer.from(authTagHex, 'hex');
  const encrypted = Buffer.from(encryptedHex, 'hex');

  if (iv.length !== 12 || authTag.length !== 16) {
    throw new Error('Parâmetros IV ou AuthTag inválidos para AES-256-GCM.');
  }

  const key = resolveAesKey(customKey);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  return decrypted.toString('utf8');
}

/**
 * Gera token público criptograficamente seguro (128 bits / base64url) para URL do QR Code.
 */
function generatePublicToken() {
  return crypto.randomBytes(16).toString('base64url');
}

/**
 * Gera código curto legível para suporte no Caixa (ex: KRM-4829).
 */
function generateShortCode(prefix = 'KRM') {
  const num = crypto.randomInt(1000, 10000);
  return `${prefix}-${num}`;
}

/**
 * Constrói o manifesto oficial do Mercado Pago para validação de x-signature.
 */
function buildMpSignatureManifest({ dataId, xRequestId, ts }) {
  const parts = [];
  if (dataId !== undefined && dataId !== null && String(dataId) !== '') {
    parts.push(`id:${String(dataId).toLowerCase()};`);
  }
  if (xRequestId !== undefined && xRequestId !== null && String(xRequestId) !== '') {
    parts.push(`request-id:${String(xRequestId)};`);
  }
  if (ts !== undefined && ts !== null && String(ts) !== '') {
    parts.push(`ts:${String(ts)};`);
  }
  return parts.join('');
}

/**
 * Gera cabeçalho x-signature compatível com Mercado Pago Webhooks.
 */
function buildMercadoPagoSignature({ dataId, xRequestId, ts, secret = env.MP_WEBHOOK_SECRET }) {
  const timestamp = String(ts || Math.floor(Date.now() / 1000));
  const manifest = buildMpSignatureManifest({ dataId, xRequestId, ts: timestamp });
  const v1 = crypto.createHmac('sha256', secret).update(manifest).digest('hex');
  return `ts=${timestamp},v1=${v1}`;
}

/**
 * Valida cabeçalho x-signature do Mercado Pago com crypto.timingSafeEqual.
 */
function verifyMercadoPagoSignature({
  xSignature,
  xRequestId,
  dataId,
  secret = env.MP_WEBHOOK_SECRET,
}) {
  if (!xSignature || typeof xSignature !== 'string' || !secret) {
    return false;
  }

  let ts = null;
  let v1 = null;

  for (const part of xSignature.split(',')) {
    const [rawKey, rawVal] = part.split('=', 2);
    if (!rawKey || !rawVal) continue;
    const key = rawKey.trim();
    const val = rawVal.trim();
    if (key === 'ts') ts = val;
    if (key === 'v1') v1 = val;
  }

  if (!ts || !v1 || !/^[0-9a-fA-F]{64}$/.test(v1)) {
    return false;
  }

  const manifest = buildMpSignatureManifest({ dataId, xRequestId, ts });
  const expectedHex = crypto.createHmac('sha256', secret).update(manifest).digest('hex');

  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const receivedBuf = Buffer.from(v1, 'hex');

  if (expectedBuf.length !== receivedBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(expectedBuf, receivedBuf);
}

module.exports = {
  resolveAesKey,
  encryptToken,
  decryptToken,
  generatePublicToken,
  generateShortCode,
  buildMpSignatureManifest,
  buildMercadoPagoSignature,
  verifyMercadoPagoSignature,
};
