'use strict';

const crypto = require('crypto');
const QRCode = require('qrcode');
const { env } = require('../../config/env');
const { AppError } = require('../../lib/errors');
const { encryptToken } = require('../../lib/crypto');
const { PaymentGatewayProvider } = require('./PaymentGatewayProvider');
const { timingSafeStringEqual } = require('./WooviPixProvider');

/**
 * Adapter Sandbox/Mock para desenvolvimento e testes locais (GATEWAY_MOCK_MODE=true).
 * Simula provisionamento Woovi + Asaas, geração de Pix/Cartão e validação HMAC real.
 */
class MockGatewayProvider extends PaymentGatewayProvider {
  constructor({
    wooviWebhookSecret = env.WOOVI_WEBHOOK_SECRET,
    asaasWebhookToken = env.ASAAS_WEBHOOK_TOKEN,
  } = {}) {
    super('MOCK');
    this.wooviWebhookSecret = wooviWebhookSecret;
    this.asaasWebhookToken = asaasWebhookToken;
  }

  async createSubaccount(orgData) {
    const slug = String(orgData.organizationId || 'org').slice(0, 8);
    const mockApiKey = `asaas_mock_key_${slug}_${Date.now()}`;
    return {
      wooviSubaccountId: `woovi_mock_sub_${slug}`,
      wooviPixKey: orgData.wooviPixKey || `pix.${slug}@sandbox.kerme.br`,
      wooviPixKeyType: orgData.wooviPixKeyType || 'EMAIL',
      asaasAccountId: `asaas_mock_acc_${slug}`,
      asaasWalletId: `asaas_mock_wallet_${slug}`,
      asaasSubaccountApiKeyEncrypted: encryptToken(mockApiKey),
    };
  }

  async createCharge(intentData) {
    const { intent, paymentMethod } = intentData;

    if (paymentMethod === 'CREDIT_CARD') {
      if (!intentData.creditCardToken) {
        throw new AppError(
          'Token de cartão de crédito obrigatório.',
          400,
          'CREDIT_CARD_TOKEN_REQUIRED'
        );
      }
      return {
        gatewayPaymentId: `mock_asaas_${intent.id.replace(/-/g, '').slice(0, 16)}`,
        qrCode: null,
        qrCodeBase64: null,
        status: 'PENDING',
      };
    }

    const totalReais = (intent.chargedTotalCents / 100).toFixed(2);
    const mockPixEmv = `00020126580014br.gov.bcb.pix0136woovi-mock-${intent.id.slice(0, 18)}520400005303986540${totalReais.length}${totalReais}5802BR5919CORTEXKERMEWOOVIMCK6009SAOPAULO62070503***6304ABCD`;
    const dataUrl = await QRCode.toDataURL(mockPixEmv, { margin: 1, width: 320 });
    const base64Clean = dataUrl.replace(/^data:image\/png;base64,/, '');

    return {
      gatewayPaymentId: `mock_woovi_${intent.id.replace(/-/g, '').slice(0, 16)}`,
      qrCode: mockPixEmv,
      qrCodeBase64: base64Clean,
      status: 'PENDING',
    };
  }

  async fetchPaymentStatus(gatewayPaymentId) {
    return {
      gatewayPaymentId: String(gatewayPaymentId),
      approved: true,
      rejected: false,
      rawStatus: 'MOCK_APPROVED',
      paidValueCents: null,
    };
  }

  verifyAndParseWebhook(headers = {}, rawBody, parsedBody = {}, targetGateway = 'WOOVI') {
    if (targetGateway === 'ASAAS') {
      const receivedToken =
        headers['asaas-access-token'] || headers['Asaas-Access-Token'];
      if (
        !this.asaasWebhookToken ||
        typeof receivedToken !== 'string' ||
        receivedToken.trim().length === 0 ||
        !timingSafeStringEqual(receivedToken.trim(), this.asaasWebhookToken)
      ) {
        throw new AppError(
          'Token asaas-access-token inválido no modo mock.',
          401,
          'INVALID_ASAAS_WEBHOOK_TOKEN'
        );
      }
      const payment = parsedBody?.payment || {};
      return {
        eventName: String(parsedBody?.event || 'PAYMENT_CONFIRMED'),
        isPaymentEvent: true,
        gatewayPaymentId: payment.id ? String(payment.id) : null,
        externalReference: payment.externalReference ? String(payment.externalReference) : null,
        paidValueCents:
          payment.value !== undefined ? Math.round(Number(payment.value) * 100) : null,
      };
    }

    // WOOVI HMAC-SHA256 (exige rawBody explícito e não vazio)
    const hmacSig =
      headers['x-webhook-signature'] ||
      headers['X-Webhook-Signature'] ||
      headers['x-openpix-signature'];
    const hasValidRawBody =
      (Buffer.isBuffer(rawBody) && rawBody.length > 0) ||
      (typeof rawBody === 'string' && rawBody.length > 0);

    if (
      !this.wooviWebhookSecret ||
      typeof hmacSig !== 'string' ||
      hmacSig.trim().length === 0 ||
      !hasValidRawBody
    ) {
      throw new AppError(
        'Assinatura HMAC Woovi inválida no modo mock.',
        401,
        'INVALID_WOOVI_WEBHOOK_SIGNATURE'
      );
    }

    const payloadBuffer = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8');
    const expectedHex = crypto
      .createHmac('sha256', this.wooviWebhookSecret)
      .update(payloadBuffer)
      .digest('hex');

    if (!timingSafeStringEqual(hmacSig.trim(), expectedHex)) {
      throw new AppError(
        'Assinatura HMAC Woovi inválida no modo mock.',
        401,
        'INVALID_WOOVI_WEBHOOK_SIGNATURE'
      );
    }

    const charge = parsedBody?.charge || {};
    return {
      eventName: String(parsedBody?.event || 'OPENPIX:CHARGE_COMPLETED'),
      isPaymentEvent: true,
      gatewayPaymentId: charge.correlationID ? String(charge.correlationID) : null,
      paidValueCents: charge.value !== undefined ? Number(charge.value) : null,
    };
  }
}

module.exports = { MockGatewayProvider };
