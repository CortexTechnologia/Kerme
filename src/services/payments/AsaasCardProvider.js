'use strict';

const { env } = require('../../config/env');
const { AppError } = require('../../lib/errors');
const { encryptToken } = require('../../lib/crypto');
const { PaymentGatewayProvider } = require('./PaymentGatewayProvider');
const { timingSafeStringEqual } = require('./WooviPixProvider');

/**
 * Adapter Asaas para Cartão de Crédito tokenizado com Split em Subconta White-Label.
 */
class AsaasCardProvider extends PaymentGatewayProvider {
  constructor({
    fetchImpl = global.fetch,
    apiBaseUrl = env.ASAAS_API_BASE_URL,
    apiKey = env.ASAAS_API_KEY,
    cortexWalletId = env.ASAAS_CORTEX_WALLET_ID,
    webhookToken = env.ASAAS_WEBHOOK_TOKEN,
  } = {}) {
    super('ASAAS');
    this.fetchImpl = fetchImpl;
    this.apiBaseUrl = apiBaseUrl;
    this.apiKey = apiKey;
    this.cortexWalletId = cortexWalletId;
    this.webhookToken = webhookToken;
  }

  async createSubaccount(orgData) {
    const cleanDoc = String(orgData.document || '').replace(/\D/g, '');
    const isCnpj = cleanDoc.length === 14;

    const payload = {
      name: orgData.name,
      email: orgData.email,
      cpfCnpj: cleanDoc,
      mobilePhone: String(orgData.phone || '').replace(/\D/g, ''),
      address: orgData.address,
      addressNumber: orgData.addressNumber,
      province: orgData.province,
      postalCode: String(orgData.postalCode || '').replace(/\D/g, ''),
      incomeValue: 10000,
      ...(isCnpj ? { companyType: 'ASSOCIATION' } : {}),
      ...(orgData.bankCode && orgData.bankAgency && orgData.bankAccount
        ? {
            bankAccount: {
              bank: { code: orgData.bankCode },
              accountName: orgData.name,
              ownerName: orgData.name,
              cpfCnpj: cleanDoc,
              agency: orgData.bankAgency,
              account: orgData.bankAccount,
              accountDigit: orgData.bankAccountDigit || '0',
              bankAccountType: orgData.bankAccountType || 'CONTA_CORRENTE',
            },
          }
        : {}),
    };

    const response = await this.fetchImpl(`${this.apiBaseUrl}/v3/accounts`, {
      method: 'POST',
      headers: {
        access_token: this.apiKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.walletId) {
      const apiErrMsg = data.errors?.[0]?.description || data.message;
      throw new AppError(
        apiErrMsg || 'Falha ao criar subconta white-label no Asaas.',
        502,
        'ASAAS_SUBACCOUNT_FAILED'
      );
    }

    const encryptedSubKey = data.apiKey ? encryptToken(String(data.apiKey)) : null;

    return {
      asaasAccountId: String(data.id || ''),
      asaasWalletId: String(data.walletId),
      asaasSubaccountApiKeyEncrypted: encryptedSubKey,
    };
  }

  async createCharge(intentData) {
    const {
      intent,
      card,
      event,
      organization,
      creditCardToken,
      customerId,
      remoteIp,
    } = intentData;

    if (!organization.asaasWalletId) {
      throw new AppError(
        'Organização não possui Subconta Asaas configurada para Cartão de Crédito.',
        422,
        'ASAAS_NOT_CONFIGURED'
      );
    }

    if (!creditCardToken || typeof creditCardToken !== 'string') {
      throw new AppError(
        'Token de cartão de crédito obrigatório (dados brutos de cartão não são aceitos).',
        400,
        'CREDIT_CARD_TOKEN_REQUIRED'
      );
    }

    const split = [];
    if (intent.cortexFeeCents > 0 && this.cortexWalletId) {
      split.push({
        walletId: this.cortexWalletId,
        fixedValue: Number((intent.cortexFeeCents / 100).toFixed(2)),
      });
    }
    if (intent.organizerNetCents > 0) {
      split.push({
        walletId: organization.asaasWalletId,
        fixedValue: Number((intent.organizerNetCents / 100).toFixed(2)),
      });
    }

    const dueDate = new Date().toISOString().slice(0, 10);

    const payload = {
      customer: customerId || `cus_card_${card.shortCode.toLowerCase()}`,
      billingType: 'CREDIT_CARD',
      value: Number((intent.chargedTotalCents / 100).toFixed(2)),
      dueDate,
      description: `Recarga ${event.name} (${card.shortCode})`,
      externalReference: intent.id,
      creditCardToken,
      remoteIp: remoteIp || '127.0.0.1',
      split,
    };

    const response = await this.fetchImpl(`${this.apiBaseUrl}/v3/payments`, {
      method: 'POST',
      headers: {
        access_token: this.apiKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.id) {
      const apiErrMsg = data.errors?.[0]?.description || data.message;
      throw new AppError(
        apiErrMsg || 'Pagamento com Cartão de Crédito recusado no Asaas.',
        502,
        'ASAAS_CHARGE_FAILED'
      );
    }

    const rawStatus = String(data.status || 'PENDING').toUpperCase();
    return {
      gatewayPaymentId: String(data.id),
      qrCode: null,
      qrCodeBase64: null,
      status: rawStatus === 'CONFIRMED' || rawStatus === 'RECEIVED' ? 'APPROVED' : 'PENDING',
    };
  }

  async fetchPaymentStatus(gatewayPaymentId) {
    const response = await this.fetchImpl(
      `${this.apiBaseUrl}/v3/payments/${encodeURIComponent(gatewayPaymentId)}`,
      {
        method: 'GET',
        headers: {
          access_token: this.apiKey,
          Accept: 'application/json',
        },
      }
    );

    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.id) {
      throw new AppError(
        'Não foi possível verificar o status do pagamento na API do Asaas.',
        502,
        'ASAAS_STATUS_VERIFY_FAILED'
      );
    }

    const rawStatus = String(data.status || '').toUpperCase();
    return {
      gatewayPaymentId: String(data.id),
      externalReference: data.externalReference ? String(data.externalReference) : null,
      approved: rawStatus === 'CONFIRMED' || rawStatus === 'RECEIVED',
      rejected:
        rawStatus === 'REFUNDED' ||
        rawStatus === 'CHARGEBACK_REQUESTED' ||
        rawStatus === 'OVERDUE',
      rawStatus,
      paidValueCents:
        data.value !== undefined ? Math.round(Number(data.value) * 100) : null,
    };
  }

  verifyAndParseWebhook(headers = {}, _rawBody, parsedBody = {}) {
    if (!this.webhookToken) {
      throw new AppError('ASAAS_WEBHOOK_TOKEN não configurado.', 500, 'WEBHOOK_SECRET_MISSING');
    }

    const receivedToken =
      headers['asaas-access-token'] || headers['Asaas-Access-Token'];

    if (
      typeof receivedToken !== 'string' ||
      receivedToken.trim().length === 0 ||
      !timingSafeStringEqual(receivedToken.trim(), this.webhookToken)
    ) {
      throw new AppError(
        'Token asaas-access-token do webhook Asaas inválido.',
        401,
        'INVALID_ASAAS_WEBHOOK_TOKEN'
      );
    }

    const eventName = String(parsedBody?.event || '').toUpperCase();
    const payment = parsedBody?.payment || {};
    const gatewayPaymentId = payment.id ? String(payment.id) : null;

    return {
      eventName,
      isPaymentEvent:
        eventName === 'PAYMENT_CONFIRMED' ||
        eventName === 'PAYMENT_RECEIVED' ||
        eventName === 'PAYMENT_OVERDUE' ||
        Boolean(gatewayPaymentId),
      gatewayPaymentId,
      externalReference: payment.externalReference
        ? String(payment.externalReference)
        : null,
      paidValueCents:
        payment.value !== undefined ? Math.round(Number(payment.value) * 100) : null,
    };
  }
}

module.exports = { AsaasCardProvider };
