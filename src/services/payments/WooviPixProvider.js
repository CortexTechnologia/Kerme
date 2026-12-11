'use strict';

const crypto = require('crypto');
const { env } = require('../../config/env');
const { AppError } = require('../../lib/errors');
const { PaymentGatewayProvider } = require('./PaymentGatewayProvider');

function timingSafeStringEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Adapter Woovi (OpenPix) para cobranças Pix D+0 com Split automático.
 */
class WooviPixProvider extends PaymentGatewayProvider {
  constructor({
    fetchImpl = global.fetch,
    apiBaseUrl = env.WOOVI_API_BASE_URL,
    appId = env.WOOVI_APP_ID,
    cortexPixKey = env.WOOVI_CORTEX_PIX_KEY,
    webhookSecret = env.WOOVI_WEBHOOK_SECRET,
  } = {}) {
    super('WOOVI');
    this.fetchImpl = fetchImpl;
    this.apiBaseUrl = apiBaseUrl;
    this.appId = appId;
    this.cortexPixKey = cortexPixKey;
    this.webhookSecret = webhookSecret;
  }

  async createSubaccount(orgData) {
    if (!orgData.wooviPixKey) {
      throw new AppError('Chave Pix do contratante é obrigatória para ativar a Woovi.', 400, 'WOOVI_PIX_KEY_REQUIRED');
    }

    const response = await this.fetchImpl(`${this.apiBaseUrl}/api/v1/subaccount`, {
      method: 'POST',
      headers: {
        Authorization: this.appId,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        name: orgData.name,
        pixKey: orgData.wooviPixKey,
      }),
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      // Se subconta já existe para essa chave Pix, reutiliza
      if (response.status === 409 || String(data.error || '').toLowerCase().includes('already')) {
        return {
          wooviSubaccountId: data.subAccount?.pixKey || orgData.wooviPixKey,
          wooviPixKey: orgData.wooviPixKey,
          wooviPixKeyType: orgData.wooviPixKeyType || 'EVP',
        };
      }
      throw new AppError(
        data.error || data.message || 'Falha ao provisionar subconta Woovi (Pix).',
        502,
        'WOOVI_SUBACCOUNT_FAILED'
      );
    }

    return {
      wooviSubaccountId:
        data.subAccount?.id || data.subAccount?.pixKey || orgData.wooviPixKey,
      wooviPixKey: orgData.wooviPixKey,
      wooviPixKeyType: orgData.wooviPixKeyType || 'EVP',
    };
  }

  async createCharge(intentData) {
    const { intent, card, event, organization } = intentData;

    if (!organization.wooviPixKey) {
      throw new AppError(
        'Organização não possui Chave Pix Woovi configurada.',
        422,
        'WOOVI_NOT_CONFIGURED'
      );
    }

    const splits = [];
    if (intent.cortexFeeCents > 0 && this.cortexPixKey) {
      splits.push({
        value: intent.cortexFeeCents,
        pixKey: this.cortexPixKey,
        splitType: 'SPLIT_INTERNAL_TRANSFER',
      });
    }
    if (intent.organizerNetCents > 0) {
      splits.push({
        value: intent.organizerNetCents,
        pixKey: organization.wooviPixKey,
        splitType: 'SPLIT_SUB_ACCOUNT',
      });
    }

    const payload = {
      correlationID: intent.id,
      value: intent.chargedTotalCents,
      comment: `Recarga ${event.name} (${card.shortCode})`,
      expiresIn: 1800, // 30 minutos
      additionalInfo: [
        { key: 'eventId', value: event.id },
        { key: 'cardShortCode', value: card.shortCode },
        { key: 'creditAmountCents', value: String(intent.creditAmountCents) },
      ],
      splits,
    };

    const response = await this.fetchImpl(`${this.apiBaseUrl}/api/v1/charge`, {
      method: 'POST',
      headers: {
        Authorization: this.appId,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.charge) {
      throw new AppError(
        data.error || data.message || 'Falha ao gerar cobrança Pix na Woovi.',
        502,
        'WOOVI_CHARGE_FAILED'
      );
    }

    const charge = data.charge;
    return {
      gatewayPaymentId: String(charge.correlationID || charge.identifier || intent.id),
      qrCode: data.brCode || charge.brCode || null,
      qrCodeBase64: charge.qrCodeImage || null,
      status: 'PENDING',
    };
  }

  async fetchPaymentStatus(gatewayPaymentId) {
    const response = await this.fetchImpl(
      `${this.apiBaseUrl}/api/v1/charge/${encodeURIComponent(gatewayPaymentId)}`,
      {
        method: 'GET',
        headers: {
          Authorization: this.appId,
          Accept: 'application/json',
        },
      }
    );

    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.charge) {
      throw new AppError(
        'Não foi possível verificar o status da cobrança Pix na Woovi.',
        502,
        'WOOVI_STATUS_VERIFY_FAILED'
      );
    }

    const rawStatus = String(data.charge.status || '').toUpperCase();
    return {
      gatewayPaymentId: String(data.charge.correlationID || gatewayPaymentId),
      approved: rawStatus === 'COMPLETED',
      rejected: rawStatus === 'EXPIRED',
      rawStatus,
      paidValueCents: Number(data.charge.value || 0),
    };
  }

  verifyAndParseWebhook(headers = {}, rawBody, parsedBody = {}) {
    if (!this.webhookSecret) {
      throw new AppError('WOOVI_WEBHOOK_SECRET não configurado.', 500, 'WEBHOOK_SECRET_MISSING');
    }

    const hmacSig =
      headers['x-webhook-signature'] ||
      headers['X-Webhook-Signature'] ||
      headers['x-openpix-signature'];
    const authHeader = headers.authorization || headers.Authorization;

    // Rejeita header duplicado (HTTP header pollution)
    if (Array.isArray(hmacSig) || Array.isArray(authHeader)) {
      throw new AppError(
        'Cabeçalho de assinatura do webhook Woovi inválido.',
        401,
        'INVALID_WOOVI_WEBHOOK_SIGNATURE'
      );
    }

    let valid = false;

    if (typeof hmacSig === 'string' && hmacSig.trim().length > 0) {
      // Exige rawBody explícito e não vazio para integridade criptográfica do HMAC
      const hasValidRawBody =
        (Buffer.isBuffer(rawBody) && rawBody.length > 0) ||
        (typeof rawBody === 'string' && rawBody.length > 0);
      if (!hasValidRawBody) {
        throw new AppError(
          'Corpo bruto (rawBody) ausente para validação HMAC do webhook Woovi.',
          401,
          'INVALID_WOOVI_WEBHOOK_SIGNATURE'
        );
      }

      const payloadBuffer = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8');
      const expectedHex = crypto
        .createHmac('sha256', this.webhookSecret)
        .update(payloadBuffer)
        .digest('hex');
      valid = timingSafeStringEqual(hmacSig.trim(), expectedHex);
    } else if (typeof authHeader === 'string' && authHeader.trim().length > 0) {
      const token = authHeader.replace(/^Bearer\s+/i, '').trim();
      valid = token.length > 0 && timingSafeStringEqual(token, this.webhookSecret);
    }

    if (!valid) {
      throw new AppError(
        'Assinatura ou token do webhook Woovi inválido.',
        401,
        'INVALID_WOOVI_WEBHOOK_SIGNATURE'
      );
    }

    const eventName = String(parsedBody?.event || '').toUpperCase();
    const charge = parsedBody?.charge || parsedBody?.pix?.charge || {};
    const gatewayPaymentId =
      charge.correlationID ||
      parsedBody?.correlationID ||
      parsedBody?.data?.correlationID ||
      null;

    return {
      eventName,
      isPaymentEvent:
        eventName === 'OPENPIX:CHARGE_COMPLETED' ||
        eventName === 'OPENPIX:CHARGE_EXPIRED' ||
        Boolean(gatewayPaymentId),
      gatewayPaymentId: gatewayPaymentId ? String(gatewayPaymentId) : null,
      paidValueCents: charge.value !== undefined ? Number(charge.value) : null,
    };
  }
}

module.exports = { WooviPixProvider, timingSafeStringEqual };
