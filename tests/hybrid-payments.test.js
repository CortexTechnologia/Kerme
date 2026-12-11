import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';

import appModule from '../src/app.js';
import cryptoModule from '../src/lib/crypto.js';
import feeCalcModule from '../src/services/payments/feeCalculator.js';
import orchestratorModule from '../src/services/payments/paymentOrchestrator.js';
import wooviModule from '../src/services/payments/WooviPixProvider.js';
import asaasModule from '../src/services/payments/AsaasCardProvider.js';
import lookupModule from '../src/services/documentLookupService.js';
import inMemoryHelper from './helpers/inMemoryPrisma.js';

const { createApp } = appModule;
const { decryptToken, generatePublicToken } = cryptoModule;
const {
  MIN_CREDIT_CARD_RECHARGE_CENTS,
  calculateGrossUpTotalCents,
  calculateCheckoutBreakdown,
} = feeCalcModule;
const {
  onboardOrganizationReceivers,
  createOnlineRechargeIntent,
  handleGatewayWebhook,
  signWooviWebhookPayload,
} = orchestratorModule;
const { WooviPixProvider } = wooviModule;
const { AsaasCardProvider } = asaasModule;
const { lookupCnpj, lookupCep } = lookupModule;
const { createInMemoryPrisma } = inMemoryHelper;

describe('Arquitetura Híbrida (Woovi Pix + Asaas Cartão) com Gross-Up e Split', () => {
  let prisma;
  let app;
  let fixture;

  beforeEach(async () => {
    process.env.NODE_ENV = 'test';
    prisma = createInMemoryPrisma();
    app = createApp({ prisma });

    const passHash = await bcrypt.hash('Admin@2026', 4);
    const org = await prisma.organization.create({
      data: {
        name: 'Paróquia Santa Terezinha',
        document: '11.222.333/0001-81',
      },
    });
    const event = await prisma.event.create({
      data: {
        organizationId: org.id,
        name: 'Festa Junina Santa Terezinha',
        slug: 'festa-santa-terezinha',
        status: 'ACTIVE',
        onlineFeePercent: 400, // 4,00%
        physicalFeePercent: 300,
        minRechargeCents: 500,
      },
    });
    const admin = await prisma.user.create({
      data: {
        organizationId: org.id,
        eventId: event.id,
        name: 'Tesoureiro',
        email: 'tesoureiro@st.org.br',
        passwordHash: passHash,
        role: 'EVENT_ADMIN',
        active: true,
      },
    });
    const card = await prisma.card.create({
      data: {
        eventId: event.id,
        publicToken: generatePublicToken(),
        shortCode: 'KRM-7777',
        balanceCents: 0,
        status: 'ACTIVE',
      },
    });

    fixture = { org, event, admin, card };
  });

  it('calcula exatamente o Gross-Up em inteiros para Woovi Pix (piso R$ 0,50 / teto R$ 5,00) e Asaas Cartão', () => {
    // 1) Pix R$ 20,00 (2000): 0,80% daria 17 centavos -> piso mínimo 50 centavos
    const pix20 = calculateCheckoutBreakdown({
      creditAmountCents: 2000,
      paymentMethod: 'PIX',
      onlineFeePercent: 400,
    });
    expect(pix20.convenienceFeeCents).toBe(50);
    expect(pix20.chargedTotalCents).toBe(2050);
    expect(pix20.cortexFeeCents).toBe(80); // 4% sobre creditAmountCents (2000)
    expect(pix20.organizerNetCents).toBe(1920);
    expect(pix20.chargedTotalCents - pix20.gatewayFeeEstimateCents).toBeGreaterThanOrEqual(2000);

    // 2) Pix R$ 100,00 (10000): 0,80% gross-up -> 81 centavos
    const pix100 = calculateCheckoutBreakdown({
      creditAmountCents: 10000,
      paymentMethod: 'PIX',
      onlineFeePercent: 400,
    });
    expect(pix100.convenienceFeeCents).toBe(81);
    expect(pix100.chargedTotalCents).toBe(10081);
    expect(pix100.chargedTotalCents - pix100.gatewayFeeEstimateCents).toBeGreaterThanOrEqual(10000);

    // 3) Pix R$ 1.000,00 (100000): teto máximo de 500 centavos (R$ 5,00)
    const pix1000 = calculateCheckoutBreakdown({
      creditAmountCents: 100000,
      paymentMethod: 'PIX',
      onlineFeePercent: 400,
    });
    expect(pix1000.convenienceFeeCents).toBe(500);
    expect(pix1000.chargedTotalCents).toBe(100500);

    // 4) Cartão de Crédito R$ 50,00 (5000): R$ 0,49 fixo + 2,99% MDR
    const card50 = calculateCheckoutBreakdown({
      creditAmountCents: 5000,
      paymentMethod: 'CREDIT_CARD',
      onlineFeePercent: 400,
    });
    const expectedTotal = calculateGrossUpTotalCents({
      creditAmountCents: 5000,
      fixedFeeCents: 49,
      percentBps: 299,
    });
    expect(card50.chargedTotalCents).toBe(expectedTotal); // 5205
    expect(card50.convenienceFeeCents).toBe(205);
    expect(card50.cortexFeeCents).toBe(200); // 4% sobre creditAmountCents (5000)
    expect(card50.organizerNetCents).toBe(4800);
    expect(card50.chargedTotalCents - card50.gatewayFeeEstimateCents).toBeGreaterThanOrEqual(5000);

    // 5) Trava de valor mínimo no Cartão de Crédito (< R$ 25,00 = 2500 centavos)
    expect(() =>
      calculateCheckoutBreakdown({
        creditAmountCents: MIN_CREDIT_CARD_RECHARGE_CENTS - 1,
        paymentMethod: 'CREDIT_CARD',
        onlineFeePercent: 400,
      })
    ).toThrow(/R\$ 25,00/);
  });

  it('bloqueia Cartão de Crédito abaixo de R$ 25,00 e rejeita dados brutos de cartão no endpoint /checkout', async () => {
    // Recarga de R$ 20,00 (2000) no Cartão bloqueada com 400 CREDIT_CARD_MIN_AMOUNT
    const minRes = await request(app)
      .post(`/api/public/cards/${fixture.card.publicToken}/checkout`)
      .send({
        creditAmountCents: 2000,
        paymentMethod: 'CREDIT_CARD',
        creditCardToken: 'tok_asaas_4242_abcdef',
        idempotencyKey: 'card-below-min-001',
        acceptedTerms: true,
      })
      .expect(400);
    expect(minRes.body.error.code).toBe('CREDIT_CARD_MIN_AMOUNT');

    // Envio de campo bruto cardNumber/cvv é rejeitado pelo schema .strict()
    await request(app)
      .post(`/api/public/cards/${fixture.card.publicToken}/checkout`)
      .send({
        creditAmountCents: 5000,
        paymentMethod: 'CREDIT_CARD',
        creditCardToken: 'tok_asaas_4242_abcdef',
        cardNumber: '4111111111111111',
        idempotencyKey: 'raw-pan-rejected-001',
        acceptedTerms: true,
      })
      .expect(400);
  });

  it('executa onboarding duplo (Woovi + Asaas com AES-256-GCM), cria splits exatos e valida webhooks idempotentes Woovi e Asaas', async () => {
    const wooviSecret = 'woovi_secret_test_2026';
    const asaasWebhookToken = 'asaas_webhook_token_test_2026';
    const capturedCalls = [];

    const fakeFetch = async (url, options = {}) => {
      const bodyObj = options.body ? JSON.parse(options.body) : null;
      capturedCalls.push({ url, method: options.method || 'GET', body: bodyObj });

      // Woovi: criar subconta
      if (url.endsWith('/api/v1/subaccount')) {
        return {
          ok: true,
          async json() {
            return { subAccount: { id: 'woovi_sub_st_01', pixKey: bodyObj.pixKey } };
          },
        };
      }

      // Asaas: criar subconta white-label
      if (url.endsWith('/v3/accounts')) {
        return {
          ok: true,
          async json() {
            return {
              id: 'acc_asaas_st_01',
              walletId: 'wallet_asaas_st_01',
              apiKey: '$aact_prod_secret_subaccount_key_123',
            };
          },
        };
      }

      // Woovi: criar cobrança Pix com split
      if (url.endsWith('/api/v1/charge') && options.method === 'POST') {
        return {
          ok: true,
          async json() {
            return {
              brCode: '00020126580014br.gov.bcb.pix-woovi-live',
              charge: {
                correlationID: bodyObj.correlationID,
                value: bodyObj.value,
                qrCodeImage: 'https://api.woovi.com/qr/mock.png',
              },
            };
          },
        };
      }

      // Woovi: verificar status oficial
      if (url.includes('/api/v1/charge/') && (options.method || 'GET') === 'GET') {
        const chargeCall = capturedCalls.find((c) => c.url.endsWith('/api/v1/charge'));
        return {
          ok: true,
          async json() {
            return {
              charge: {
                correlationID: chargeCall.body.correlationID,
                status: 'COMPLETED',
                value: chargeCall.body.value,
              },
            };
          },
        };
      }

      // Asaas: criar cobrança Cartão de Crédito com split
      if (url.endsWith('/v3/payments') && options.method === 'POST') {
        return {
          ok: true,
          async json() {
            return {
              id: 'pay_asaas_998877',
              status: 'PENDING',
              value: bodyObj.value,
            };
          },
        };
      }

      // Asaas: verificar status oficial
      if (url.includes('/v3/payments/pay_asaas_998877') && (options.method || 'GET') === 'GET') {
        const payCall = capturedCalls.find((c) => c.url.endsWith('/v3/payments'));
        return {
          ok: true,
          async json() {
            return {
              id: 'pay_asaas_998877',
              status: 'CONFIRMED',
              externalReference: payCall.body.externalReference,
              value: payCall.body.value,
            };
          },
        };
      }

      throw new Error(`Unexpected URL: ${url}`);
    };

    const wooviProvider = new WooviPixProvider({
      fetchImpl: fakeFetch,
      appId: 'woovi_app_id',
      cortexPixKey: 'pix@cortex.com.br',
      webhookSecret: wooviSecret,
    });

    const asaasProvider = new AsaasCardProvider({
      fetchImpl: fakeFetch,
      apiKey: 'asaas_master_key',
      cortexWalletId: 'wallet_cortex_master',
      webhookToken: asaasWebhookToken,
    });

    // 1. Onboarding zero-fricção (apenas CNPJ + Chave Pix): hidrata CNPJ.ws e provisiona Woovi + Asaas em paralelo
    const cnpjWsFetch = async (url) => {
      if (url === 'https://publica.cnpj.ws/cnpj/11222333000181') {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              cnpj_raiz: '11222333',
              razao_social: 'PAROQUIA SANTA TEREZINHA LTDA',
              porte: { id: '05', descricao: 'Demais' },
              natureza_juridica: { id: '3220', descricao: 'Organização Religiosa' },
              estabelecimento: {
                cnpj: '11222333000181',
                nome_fantasia: 'SANTA TEREZINHA',
                situacao_cadastral: 'Ativa',
                tipo_logradouro: 'PRACA',
                logradouro: 'DA MATRIZ',
                numero: '10',
                complemento: 'SALA 1',
                bairro: 'CENTRO',
                cep: '01001000',
                ddd1: '11',
                telefone1: '999998888',
                email: 'contato@st.org.br',
                atividade_principal: { descricao: 'Atividades de organizações religiosas' },
                cidade: { nome: 'SAO PAULO' },
                estado: { sigla: 'SP' },
              },
            };
          },
        };
      }
      throw new Error(`Unexpected lookup URL: ${url}`);
    };

    const firstSetup = await onboardOrganizationReceivers(
      prisma,
      fixture.org.id,
      {
        document: '11.222.333/0001-81',
        wooviPixKey: '11222333000181',
        wooviPixKeyType: 'CNPJ',
      },
      {
        mockMode: false,
        wooviProvider,
        asaasProvider,
        lookupFetchImpl: cnpjWsFetch,
        adminEmail: 'tesoureiro@st.org.br',
      }
    );

    expect(firstSetup.idempotency).toEqual({ reusedWoovi: false, reusedAsaas: false });

    // Confirma payload Asaas com incomeValue: 10000 e e-mail do EVENT_ADMIN logado + dados CNPJ.ws
    const asaasSubCall = capturedCalls.find((c) => c.url.endsWith('/v3/accounts'));
    expect(asaasSubCall.body.incomeValue).toBe(10000);
    expect(asaasSubCall.body.email).toBe('tesoureiro@st.org.br');
    expect(asaasSubCall.body.name).toBe('PAROQUIA SANTA TEREZINHA LTDA');
    expect(asaasSubCall.body.postalCode).toBe('01001000');
    expect(asaasSubCall.body.address).toBe('PRACA DA MATRIZ');
    expect(asaasSubCall.body.mobilePhone).toBe('11999998888');

    // Segunda execução é 100% idempotente e NÃO cria subcontas duplicadas na Woovi ou no Asaas
    const secondSetup = await onboardOrganizationReceivers(
      prisma,
      fixture.org.id,
      {
        document: '11.222.333/0001-81',
        wooviPixKey: '11222333000181',
        wooviPixKeyType: 'CNPJ',
      },
      {
        mockMode: false,
        wooviProvider,
        asaasProvider,
        lookupFetchImpl: cnpjWsFetch,
        adminEmail: 'tesoureiro@st.org.br',
      }
    );
    expect(secondSetup.idempotency).toEqual({ reusedWoovi: true, reusedAsaas: true });
    expect(capturedCalls.filter((c) => c.url.endsWith('/v3/accounts'))).toHaveLength(1);
    expect(capturedCalls.filter((c) => c.url.endsWith('/api/v1/subaccount'))).toHaveLength(1);

    const orgInDb = await prisma.organization.findUnique({ where: { id: fixture.org.id } });
    expect(orgInDb.wooviSubaccountId).toBe('woovi_sub_st_01');
    expect(orgInDb.asaasWalletId).toBe('wallet_asaas_st_01');
    expect(orgInDb.asaasSubaccountApiKeyEncrypted).not.toContain('$aact_prod_secret');
    expect(decryptToken(orgInDb.asaasSubaccountApiKeyEncrypted)).toBe(
      '$aact_prod_secret_subaccount_key_123'
    );

    // 2. Checkout Pix Woovi de R$ 20,00 (creditAmountCents = 2000, convenienceFee = 50, chargedTotal = 2050)
    const pixIntentRes = await createOnlineRechargeIntent(prisma, {
      publicToken: fixture.card.publicToken,
      creditAmountCents: 2000,
      paymentMethod: 'PIX',
      idempotencyKey: 'woovi-pix-idem-1',
      mockMode: false,
      wooviProvider,
      asaasProvider,
    });

    const wooviCall = capturedCalls.find((c) => c.url.endsWith('/api/v1/charge'));
    expect(wooviCall.body.value).toBe(2050); // Cobra total com conveniência
    expect(wooviCall.body.splits).toEqual([
      { value: 80, pixKey: 'pix@cortex.com.br', splitType: 'SPLIT_INTERNAL_TRANSFER' },
      { value: 1920, pixKey: '11222333000181', splitType: 'SPLIT_SUB_ACCOUNT' },
    ]);

    // Webhook Woovi com assinatura inválida é rejeitado (401)
    const wooviBody = {
      event: 'OPENPIX:CHARGE_COMPLETED',
      charge: { correlationID: pixIntentRes.paymentIntent.gatewayPaymentId, value: 2050 },
    };
    const wooviRaw = JSON.stringify(wooviBody);

    await expect(
      handleGatewayWebhook(prisma, 'WOOVI', {
        headers: { 'x-webhook-signature': 'assinatura_invalida' },
        rawBody: wooviRaw,
        body: wooviBody,
        mockMode: false,
        wooviProvider,
        asaasProvider,
      })
    ).rejects.toMatchObject({ statusCode: 401 });

    // Webhook Woovi válido enviado 5 vezes simultaneamente credita ESTRITAMENTE 2000 (creditAmountCents) UMA vez!
    const validWooviSig = signWooviWebhookPayload(wooviRaw, wooviSecret);
    const wooviWebhooks = await Promise.all(
      Array.from({ length: 5 }, () =>
        handleGatewayWebhook(prisma, 'WOOVI', {
          headers: { 'x-webhook-signature': validWooviSig },
          rawBody: wooviRaw,
          body: wooviBody,
          mockMode: false,
          wooviProvider,
          asaasProvider,
        })
      )
    );
    expect(wooviWebhooks.every((r) => r.approved === true)).toBe(true);

    let cardState = await prisma.card.findUnique({ where: { id: fixture.card.id } });
    // Entrou apenas creditAmountCents (2000), NÃO 2050!
    expect(cardState.balanceCents).toBe(2000);

    // 3. Checkout Cartão Asaas de R$ 50,00 (creditAmountCents = 5000, convenienceFee = 205, chargedTotal = 5205)
    const cardIntentRes = await createOnlineRechargeIntent(prisma, {
      publicToken: fixture.card.publicToken,
      creditAmountCents: 5000,
      paymentMethod: 'CREDIT_CARD',
      creditCardToken: 'tok_asaas_4242_xyz',
      idempotencyKey: 'asaas-card-idem-1',
      mockMode: false,
      wooviProvider,
      asaasProvider,
    });

    const asaasCall = capturedCalls.find((c) => c.url.endsWith('/v3/payments'));
    expect(asaasCall.body.billingType).toBe('CREDIT_CARD');
    expect(asaasCall.body.value).toBe(52.05); // Cobra total com conveniência
    expect(asaasCall.body.creditCardToken).toBe('tok_asaas_4242_xyz');
    expect(asaasCall.body.split).toEqual([
      { walletId: 'wallet_cortex_master', fixedValue: 2 }, // 4% de 5000 = R$ 2,00
      { walletId: 'wallet_asaas_st_01', fixedValue: 48 }, // 5000 - 200 = R$ 48,00
    ]);

    // Webhook Asaas com token inválido é rejeitado (401)
    const asaasBody = {
      event: 'PAYMENT_CONFIRMED',
      payment: {
        id: cardIntentRes.paymentIntent.gatewayPaymentId,
        externalReference: cardIntentRes.paymentIntent.id,
        value: 52.05,
      },
    };
    await expect(
      handleGatewayWebhook(prisma, 'ASAAS', {
        headers: { 'asaas-access-token': 'token_errado' },
        rawBody: JSON.stringify(asaasBody),
        body: asaasBody,
        mockMode: false,
        wooviProvider,
        asaasProvider,
      })
    ).rejects.toMatchObject({ statusCode: 401 });

    // Webhook Asaas válido enviado 5 vezes simultaneamente credita ESTRITAMENTE 5000 UMA vez!
    const asaasWebhooks = await Promise.all(
      Array.from({ length: 5 }, () =>
        handleGatewayWebhook(prisma, 'ASAAS', {
          headers: { 'asaas-access-token': asaasWebhookToken },
          rawBody: JSON.stringify(asaasBody),
          body: asaasBody,
          mockMode: false,
          wooviProvider,
          asaasProvider,
        })
      )
    );
    expect(asaasWebhooks.every((r) => r.approved === true)).toBe(true);

    cardState = await prisma.card.findUnique({ where: { id: fixture.card.id } });
    // Saldo total no cartão QR = 2000 (Pix) + 5000 (Cartão) = 7000 centavos (zero conveniência no saldo!)
    expect(cardState.balanceCents).toBe(7000);

    const txs = await prisma.transaction.findMany({ where: { cardId: fixture.card.id } });
    expect(txs).toHaveLength(2);
    expect(txs.map((t) => t.type).sort()).toEqual(['CREDIT_ONLINE_CARD', 'CREDIT_PIX']);
  });

  it('valida lookupCnpj (CNPJ.ws), lookupCep (ViaCEP), timeout, 429 e rota POST /api/admin/payment-setup', async () => {
    // 1) Rejeita CNPJ matematicamente inválido antes da chamada externa
    await expect(lookupCnpj('12.345.678/0001-99')).rejects.toMatchObject({
      statusCode: 400,
      code: 'INVALID_CNPJ',
    });

    // 1b) Mapeia o JSON completo da API CNPJ.ws (https://publica.cnpj.ws/cnpj/{cnpj})
    const wsInfo = await lookupCnpj('11.222.333/0001-81', {
      fetchImpl: async (url) => {
        expect(url).toBe('https://publica.cnpj.ws/cnpj/11222333000181');
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              cnpj_raiz: '11222333',
              razao_social: 'PAROQUIA SAO JOSE OPERARIO',
              porte: { id: '05', descricao: 'Demais' },
              natureza_juridica: { id: '3220', descricao: 'Organização Religiosa' },
              estabelecimento: {
                cnpj: '11222333000181',
                nome_fantasia: 'SAO JOSE',
                situacao_cadastral: 'Ativa',
                tipo_logradouro: 'RUA',
                logradouro: 'DAS FLORES',
                numero: '120',
                complemento: 'FUNDOS',
                bairro: 'VILA NOVA',
                cep: '01001000',
                ddd1: '11',
                telefone1: '988887777',
                email: 'paroquia@saojose.org.br',
                atividade_principal: { descricao: 'Atividades de organizações religiosas' },
                cidade: { nome: 'São Paulo' },
                estado: { sigla: 'SP' },
              },
            };
          },
        };
      },
    });
    expect(wsInfo).toMatchObject({
      cnpj: '11222333000181',
      cnpjRaiz: '11222333',
      razaoSocial: 'PAROQUIA SAO JOSE OPERARIO',
      nomeFantasia: 'SAO JOSE',
      situacaoCadastral: 'Ativa',
      porte: 'Demais',
      naturezaJuridica: 'Organização Religiosa',
      atividadePrincipal: 'Atividades de organizações religiosas',
      postalCode: '01001000',
      address: 'RUA DAS FLORES',
      addressNumber: '120',
      complemento: 'FUNDOS',
      province: 'VILA NOVA',
      city: 'São Paulo',
      uf: 'SP',
      phone: '11988887777',
      email: 'paroquia@saojose.org.br',
    });

    // 1c) Trata rate limit 429 da API pública CNPJ.ws (3 consultas/min)
    await expect(
      lookupCnpj('11222333000181', {
        fetchImpl: async () => ({ ok: false, status: 429, async json() { return {}; } }),
      })
    ).rejects.toMatchObject({ statusCode: 429, code: 'CNPJ_WS_RATE_LIMIT' });

    // 2) Trata timeout (AbortController) na CNPJ.ws com HTTP 504 LOOKUP_TIMEOUT
    const slowFetch = (_url, opts) =>
      new Promise((_resolve, reject) => {
        opts.signal.addEventListener('abort', () => {
          const e = new Error('The operation was aborted');
          e.name = 'AbortError';
          reject(e);
        });
      });

    await expect(
      lookupCnpj('11222333000181', { fetchImpl: slowFetch, timeoutMs: 30 })
    ).rejects.toMatchObject({
      statusCode: 504,
      code: 'LOOKUP_TIMEOUT',
    });

    // 3) Consulta ViaCEP com sucesso e erro: true -> 404
    const cepOk = await lookupCep('01001-000', {
      fetchImpl: async () => ({
        ok: true,
        async json() {
          return { logradouro: 'Praça da Sé', bairro: 'Sé', localidade: 'São Paulo', uf: 'SP' };
        },
      }),
    });
    expect(cepOk.address).toBe('Praça da Sé');
    expect(cepOk.uf).toBe('SP');

    await expect(
      lookupCep('99999999', {
        fetchImpl: async () => ({
          ok: true,
          async json() {
            return { erro: true };
          },
        }),
      })
    ).rejects.toMatchObject({ statusCode: 404, code: 'CEP_NOT_FOUND' });

    // 4) Endpoint HTTP POST /api/admin/payment-setup autenticado (em modo mock)
    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'tesoureiro@st.org.br', password: 'Admin@2026' })
      .expect(200);

    const setupRes = await request(app)
      .post('/api/admin/payment-setup')
      .set('Authorization', `Bearer ${loginRes.body.token}`)
      .send({
        document: '11.222.333/0001-81',
        wooviPixKeyType: 'CNPJ',
        wooviPixKey: '11222333000181',
        name: 'Paróquia Santa Terezinha',
        postalCode: '01001000',
        address: 'Praça da Matriz',
        addressNumber: '10',
        province: 'Centro',
      })
      .expect(200);

    expect(setupRes.body.organization.wooviActive).toBe(true);
    expect(setupRes.body.organization.asaasActive).toBe(true);
    expect(setupRes.body.organization.asaasKeyEncrypted).toBe(true);
  });
});
