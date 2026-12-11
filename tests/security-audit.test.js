import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';

import appModule from '../src/app.js';
import envModule from '../src/config/env.js';
import cryptoModule from '../src/lib/crypto.js';
import ledgerModule from '../src/services/ledgerService.js';
import orchestratorModule from '../src/services/payments/paymentOrchestrator.js';
import wooviModule from '../src/services/payments/WooviPixProvider.js';
import asaasModule from '../src/services/payments/AsaasCardProvider.js';
import lookupModule from '../src/services/documentLookupService.js';
import inMemoryHelper from './helpers/inMemoryPrisma.js';

const { createApp } = appModule;
const { assertProductionEnv } = envModule;
const { generatePublicToken, encryptToken } = cryptoModule;
const { generateFinancialReportCsv, sanitizeCsvCell, closeEventAndConvertResiduals } = ledgerModule;
const {
  createOnlineRechargeIntent,
  handleGatewayWebhook,
  signWooviWebhookPayload,
} = orchestratorModule;
const { WooviPixProvider } = wooviModule;
const { AsaasCardProvider } = asaasModule;
const { lookupCnpj, lookupCep } = lookupModule;
const { createInMemoryPrisma } = inMemoryHelper;

async function loginAs(app, email, password) {
  const res = await request(app)
    .post('/api/auth/login')
    .send({ email, password })
    .expect(200);
  return res.body.token;
}

describe('Auditoria de Cibersegurança — CortexKerme', () => {
  let prisma;
  let app;
  let fx;

  beforeEach(async () => {
    process.env.NODE_ENV = 'test';
    prisma = createInMemoryPrisma();
    app = createApp({ prisma });

    const passHash = await bcrypt.hash('Segura@2026', 4);

    // SUPER_ADMIN
    const superAdmin = await prisma.user.create({
      data: {
        name: 'Master Cortex',
        email: 'master@cortex.test',
        passwordHash: passHash,
        role: 'SUPER_ADMIN',
        active: true,
      },
    });

    // TENANT A (Org A com 2 Eventos: Event A1 e Event A2)
    const orgA = await prisma.organization.create({
      data: {
        name: 'Paróquia Alfa',
        document: '11.222.333/0001-81',
        wooviSubaccountId: 'woovi_sub_alfa',
        wooviPixKey: '11222333000181',
        wooviPixKeyType: 'CNPJ',
        asaasAccountId: 'asaas_acc_alfa',
        asaasWalletId: 'asaas_wallet_alfa',
        asaasSubaccountApiKeyEncrypted: encryptToken('secret_asaas_key_alfa'),
        onboardingCompletedAt: new Date(),
      },
    });

    const eventA1 = await prisma.event.create({
      data: {
        organizationId: orgA.id,
        name: 'Festa Alfa 1',
        slug: 'festa-alfa-1',
        status: 'ACTIVE',
        onlineFeePercent: 400,
        physicalFeePercent: 300,
        allowRefunds: true,
        minRechargeCents: 500,
      },
    });

    const eventA2 = await prisma.event.create({
      data: {
        organizationId: orgA.id,
        name: 'Festa Alfa 2',
        slug: 'festa-alfa-2',
        status: 'ACTIVE',
        onlineFeePercent: 400,
        physicalFeePercent: 300,
        allowRefunds: false,
        minRechargeCents: 500,
      },
    });

    const adminA1 = await prisma.user.create({
      data: {
        organizationId: orgA.id,
        eventId: eventA1.id, // Escopo restrito a Event A1
        name: 'Admin Alfa 1',
        email: 'admin.a1@alfa.test',
        passwordHash: passHash,
        role: 'EVENT_ADMIN',
        active: true,
      },
    });

    const cashierA1 = await prisma.user.create({
      data: {
        organizationId: orgA.id,
        eventId: eventA1.id,
        name: 'Caixa Alfa 1',
        email: 'caixa.a1@alfa.test',
        passwordHash: passHash,
        role: 'CASHIER',
        active: true,
      },
    });

    const stallA1 = await prisma.stall.create({
      data: { eventId: eventA1.id, name: 'Pastel Alfa', active: true },
    });

    const prodA1Active = await prisma.product.create({
      data: { stallId: stallA1.id, name: 'Pastel Queijo', priceCents: 1000, active: true },
    });

    const prodA1Inactive = await prisma.product.create({
      data: { stallId: stallA1.id, name: 'Pastel Esgotado', priceCents: 1200, active: false },
    });

    const opA1 = await prisma.user.create({
      data: {
        organizationId: orgA.id,
        eventId: eventA1.id,
        name: 'Op Pastel Alfa',
        email: 'op.a1@alfa.test',
        passwordHash: passHash,
        role: 'STALL_OPERATOR',
        active: true,
      },
    });
    await prisma.stallOperator.create({ data: { userId: opA1.id, stallId: stallA1.id } });

    const cardA1 = await prisma.card.create({
      data: {
        eventId: eventA1.id,
        publicToken: generatePublicToken(),
        shortCode: 'ALF-1001',
        balanceCents: 5000,
        status: 'ACTIVE',
      },
    });

    // TENANT B (Org B completamente isolada)
    const orgB = await prisma.organization.create({
      data: {
        name: 'Paróquia Beta',
        document: '45.997.418/0001-53',
      },
    });

    const eventB = await prisma.event.create({
      data: {
        organizationId: orgB.id,
        name: 'Festa Beta',
        slug: 'festa-beta',
        status: 'ACTIVE',
        onlineFeePercent: 400,
        physicalFeePercent: 300,
        allowRefunds: true,
        minRechargeCents: 500,
      },
    });

    const adminB = await prisma.user.create({
      data: {
        organizationId: orgB.id,
        name: 'Admin Beta',
        email: 'admin.b@beta.test',
        passwordHash: passHash,
        role: 'EVENT_ADMIN',
        active: true,
      },
    });

    const cashierB = await prisma.user.create({
      data: {
        organizationId: orgB.id,
        eventId: eventB.id,
        name: 'Caixa Beta',
        email: 'caixa.b@beta.test',
        passwordHash: passHash,
        role: 'CASHIER',
        active: true,
      },
    });

    const stallB = await prisma.stall.create({
      data: { eventId: eventB.id, name: 'Churrasco Beta', active: true },
    });

    const prodB = await prisma.product.create({
      data: { stallId: stallB.id, name: 'Espetinho Beta', priceCents: 1500, active: true },
    });

    const opB = await prisma.user.create({
      data: {
        organizationId: orgB.id,
        eventId: eventB.id,
        name: 'Op Beta',
        email: 'op.b@beta.test',
        passwordHash: passHash,
        role: 'STALL_OPERATOR',
        active: true,
      },
    });
    await prisma.stallOperator.create({ data: { userId: opB.id, stallId: stallB.id } });

    const cardB = await prisma.card.create({
      data: {
        eventId: eventB.id,
        publicToken: generatePublicToken(),
        shortCode: 'BET-2001',
        balanceCents: 5000,
        status: 'ACTIVE',
      },
    });

    fx = {
      superAdmin,
      orgA,
      eventA1,
      eventA2,
      adminA1,
      cashierA1,
      stallA1,
      prodA1Active,
      prodA1Inactive,
      opA1,
      cardA1,
      orgB,
      eventB,
      adminB,
      cashierB,
      stallB,
      prodB,
      opB,
      cardB,
    };
  });

  // =========================================================================
  // 1. ISOLAMENTO MULTI-TENANT, IDOR/BOLA, RBAC E RECEBEDOR TRAVADO
  // =========================================================================
  describe('1. Isolamento Multi-Tenant, IDOR/BOLA e RBAC', () => {
    it('bloqueia acesso cross-tenant de EVENT_ADMIN, CASHIER e STALL_OPERATOR e isola EVENT_ADMIN por eventId', async () => {
      const tokenAdminA1 = await loginAs(app, 'admin.a1@alfa.test', 'Segura@2026');
      const tokenAdminB = await loginAs(app, 'admin.b@beta.test', 'Segura@2026');
      const tokenCashierB = await loginAs(app, 'caixa.b@beta.test', 'Segura@2026');
      const tokenOpA1 = await loginAs(app, 'op.a1@alfa.test', 'Segura@2026');
      const tokenOpB = await loginAs(app, 'op.b@beta.test', 'Segura@2026');

      // Admin B tentando ler dashboard, gerar cartões e encerrar evento da Org A -> 403
      await request(app)
        .get(`/api/admin/events/${fx.eventA1.id}/dashboard`)
        .set('Authorization', `Bearer ${tokenAdminB}`)
        .expect(403);

      await request(app)
        .post(`/api/admin/events/${fx.eventA1.id}/cards/batch`)
        .set('Authorization', `Bearer ${tokenAdminB}`)
        .send({ quantity: 5, prefix: 'HCK' })
        .expect(403);

      await request(app)
        .post(`/api/admin/events/${fx.eventA1.id}/close`)
        .set('Authorization', `Bearer ${tokenAdminB}`)
        .send({ confirmStep1: true, confirmPhrase: 'ENCERRAR' })
        .expect(403);

      // Admin A1 (vinculado somente a Event A1) tentando acessar Event A2 da mesma Org A -> 403
      await request(app)
        .get(`/api/admin/events/${fx.eventA2.id}/dashboard`)
        .set('Authorization', `Bearer ${tokenAdminA1}`)
        .expect(403);

      // Admin B tentando desativar operador da Org A -> 403
      await request(app)
        .patch(`/api/admin/operators/${fx.opA1.id}`)
        .set('Authorization', `Bearer ${tokenAdminB}`)
        .send({ active: false })
        .expect(403);

      // Caixa B tentando abrir turno ou consultar cartão no Evento A1 -> 403
      await request(app)
        .post('/api/cashier/sessions/open')
        .set('Authorization', `Bearer ${tokenCashierB}`)
        .send({ eventId: fx.eventA1.id, openingFloatCents: 1000 })
        .expect(403);

      // Operador da Barraca B tentando cobrar na Barraca A1 ou listar vendas dela -> 403
      await request(app)
        .post('/api/stall/charge')
        .set('Authorization', `Bearer ${tokenOpB}`)
        .send({
          stallId: fx.stallA1.id,
          qrContent: fx.cardA1.publicToken,
          items: [{ productId: fx.prodA1Active.id, quantity: 1 }],
          idempotencyKey: 'cross-tenant-charge-001',
        })
        .expect(403);

      await request(app)
        .get(`/api/stall/${fx.stallA1.id}/recent-sales`)
        .set('Authorization', `Bearer ${tokenOpB}`)
        .expect(403);

      // Venda legítima na Barraca A1 seguida de tentativa de estorno pelo Operador B -> 403
      const saleRes = await request(app)
        .post('/api/stall/charge')
        .set('Authorization', `Bearer ${tokenOpA1}`)
        .send({
          stallId: fx.stallA1.id,
          qrContent: fx.cardA1.publicToken,
          items: [{ productId: fx.prodA1Active.id, quantity: 1 }],
          idempotencyKey: 'shared-idem-key-secret-01',
        })
        .expect(200);

      await request(app)
        .post(`/api/stall/transactions/${saleRes.body.transaction.id}/reverse`)
        .set('Authorization', `Bearer ${tokenOpB}`)
        .send({})
        .expect(403);

      // Reuso cross-tenant de idempotencyKey na Barraca B NÃO vaza transação/cartão da Barraca A1 -> 409
      const idemConflict = await request(app)
        .post('/api/stall/charge')
        .set('Authorization', `Bearer ${tokenOpB}`)
        .send({
          stallId: fx.stallB.id,
          qrContent: fx.cardB.publicToken,
          items: [{ productId: fx.prodB.id, quantity: 1 }],
          idempotencyKey: 'shared-idem-key-secret-01',
        })
        .expect(409);
      expect(idemConflict.body.error.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
    });

    it('bloqueia imediatamente usuário desativado (active: false), trava sobrescrita de Pix pós-onboarding e oculta chaves criptografadas no /master', async () => {
      const tokenMaster = await loginAs(app, 'master@cortex.test', 'Segura@2026');
      const tokenAdminA1 = await loginAs(app, 'admin.a1@alfa.test', 'Segura@2026');
      const tokenOpA1 = await loginAs(app, 'op.a1@alfa.test', 'Segura@2026');

      // 1) Usuário desativado perde acesso imediatamente mesmo com JWT válido
      await prisma.user.update({
        where: { id: fx.opA1.id },
        data: { active: false },
      });
      await request(app)
        .get('/api/stall/my-stalls')
        .set('Authorization', `Bearer ${tokenOpA1}`)
        .expect(401);

      // 2) EVENT_ADMIN NÃO pode redirecionar wooviPixKey após onboarding concluído -> 403 PAYOUT_RECEIVER_LOCKED
      const hijackRes = await request(app)
        .post('/api/admin/payment-setup')
        .set('Authorization', `Bearer ${tokenAdminA1}`)
        .send({
          document: '11.222.333/0001-81',
          wooviPixKeyType: 'EMAIL',
          wooviPixKey: 'atacante@evil.com',
          name: 'Paróquia Alfa',
          postalCode: '01001000',
          address: 'Praça da Matriz',
          addressNumber: '10',
          province: 'Centro',
        })
        .expect(403);
      expect(hijackRes.body.error.code).toBe('PAYOUT_RECEIVER_LOCKED');

      // 3) PATCH /api/master/organizations/:orgId nunca vaza campos *Enc / *Encrypted
      const masterPatch = await request(app)
        .patch(`/api/master/organizations/${fx.orgA.id}`)
        .set('Authorization', `Bearer ${tokenMaster}`)
        .send({ name: 'Paróquia Alfa Atualizada' })
        .expect(200);
      expect(masterPatch.body.organization.asaasSubaccountApiKeyEncrypted).toBeUndefined();
      expect(masterPatch.body.organization.mpAccessTokenEnc).toBeUndefined();
      expect(masterPatch.body.organization.mpRefreshTokenEnc).toBeUndefined();
    });
  });

  // =========================================================================
  // 2. WEBHOOKS WOOVI E ASAAS (ASSINATURA, TAMANHO, RAWBODY, VALOR E PÓS-FECHAMENTO)
  // =========================================================================
  describe('2. Validação Estrita de Webhooks Woovi e Asaas', () => {
    it('rejeita webhooks Woovi com assinatura ausente, vazia, adulterada, tamanho inválido ou rawBody indefinido', async () => {
      const payload = {
        event: 'OPENPIX:CHARGE_COMPLETED',
        charge: { correlationID: 'woovi_corr_1', value: 2050 },
      };

      // Sem cabeçalho
      await request(app).post('/api/webhooks/woovi').send(payload).expect(401);

      // Cabeçalho vazio
      await request(app)
        .post('/api/webhooks/woovi')
        .set('x-webhook-signature', '')
        .send(payload)
        .expect(401);

      // Tamanho diferente do HMAC SHA-256 (64 chars hex)
      await request(app)
        .post('/api/webhooks/woovi')
        .set('x-webhook-signature', 'curta')
        .send(payload)
        .expect(401);

      // Mesmo tamanho (64 hex) mas adulterada
      await request(app)
        .post('/api/webhooks/woovi')
        .set('x-webhook-signature', 'a'.repeat(64))
        .send(payload)
        .expect(401);

      // Provider direto com rawBody undefined -> rejeita com 401 (sem fallback para JSON.stringify({}))
      const provider = new WooviPixProvider({ webhookSecret: 'segredo_super_forte_woovi' });
      const forgedSig = signWooviWebhookPayload('{}', 'segredo_super_forte_woovi');
      expect(() =>
        provider.verifyAndParseWebhook({ 'x-webhook-signature': forgedSig }, undefined, payload)
      ).toThrow(/rawBody|inválid/i);
    });

    it('rejeita webhooks Asaas com token ausente, vazio, adulterado ou tamanho inválido', async () => {
      const payload = {
        event: 'PAYMENT_CONFIRMED',
        payment: { id: 'pay_123', value: 52.05 },
      };

      // Sem header
      await request(app).post('/api/webhooks/asaas').send(payload).expect(401);

      // Header vazio
      await request(app)
        .post('/api/webhooks/asaas')
        .set('asaas-access-token', '')
        .send(payload)
        .expect(401);

      // Tamanho diferente
      await request(app)
        .post('/api/webhooks/asaas')
        .set('asaas-access-token', 'x')
        .send(payload)
        .expect(401);

      // Token adulterado
      await request(app)
        .post('/api/webhooks/asaas')
        .set('asaas-access-token', 'dev_asaas_webhook_token_cortexkerme_9999')
        .send(payload)
        .expect(401);

      // Provider direto com array header (header pollution) -> rejeita com 401
      const provider = new AsaasCardProvider({ webhookToken: 'segredo_asaas_forte' });
      expect(() =>
        provider.verifyAndParseWebhook(
          { 'asaas-access-token': ['segredo_asaas_forte', 'outro'] },
          JSON.stringify(payload),
          payload
        )
      ).toThrow(/inválid/i);
    });

    it('bloqueia webhook com valor pago inferior ao chargedTotalCents e bloqueia webhook atrasado após encerramento do evento', async () => {
      // Cria intent Pix de R$ 20,00 (chargedTotalCents = 2050)
      const { paymentIntent } = await createOnlineRechargeIntent(prisma, {
        publicToken: fx.cardA1.publicToken,
        creditAmountCents: 2000,
        paymentMethod: 'PIX',
        idempotencyKey: 'sec-webhook-check-001',
        mockMode: true,
      });

      // 1) Webhook com valor pago abaixo de 2050 (ex: 100 centavos) -> 422 GATEWAY_AMOUNT_MISMATCH
      const underpaidBody = {
        event: 'OPENPIX:CHARGE_COMPLETED',
        charge: { correlationID: paymentIntent.gatewayPaymentId, value: 100 },
      };
      const underpaidRaw = JSON.stringify(underpaidBody);
      await request(app)
        .post('/api/webhooks/woovi')
        .set('x-webhook-signature', signWooviWebhookPayload(underpaidRaw))
        .set('Content-Type', 'application/json')
        .send(underpaidRaw)
        .expect(422);

      // 2) Encerra o evento (converte saldos residuais) e dispara webhook atrasado -> 409 EVENT_NOT_ACTIVE
      await closeEventAndConvertResiduals(prisma, {
        eventId: fx.eventA1.id,
        operatorId: fx.adminA1.id,
      });

      // Simula um PaymentIntent que ainda estivesse PENDING para testar guarda transacional de Event.status
      const lateIntent = await prisma.paymentIntent.create({
        data: {
          eventId: fx.eventA1.id,
          cardId: fx.cardA1.id,
          paymentMethod: 'PIX',
          gateway: 'MOCK',
          gatewayPaymentId: 'mock_woovi_late_after_close',
          creditAmountCents: 2000,
          convenienceFeeCents: 50,
          chargedTotalCents: 2050,
          cortexFeeCents: 80,
          organizerNetCents: 1920,
          amountCents: 2000,
          applicationFeeCents: 80,
          status: 'PENDING',
          idempotencyKey: 'late-webhook-after-close-001',
        },
      });
      // Força um cartão virgem (saldo 0) que permanece ACTIVE após o fechamento do evento
      const zeroCard = await prisma.card.create({
        data: {
          eventId: fx.eventA1.id,
          publicToken: generatePublicToken(),
          shortCode: 'ALF-ZERO',
          balanceCents: 0,
          status: 'ACTIVE',
        },
      });
      await prisma.paymentIntent.update({
        where: { id: lateIntent.id },
        data: { cardId: zeroCard.id },
      });

      const lateBody = {
        event: 'OPENPIX:CHARGE_COMPLETED',
        charge: { correlationID: 'mock_woovi_late_after_close', value: 2050 },
      };
      const lateRaw = JSON.stringify(lateBody);

      await expect(
        handleGatewayWebhook(prisma, 'WOOVI', {
          headers: { 'x-webhook-signature': signWooviWebhookPayload(lateRaw) },
          rawBody: lateRaw,
          body: lateBody,
          mockMode: true,
        })
      ).rejects.toMatchObject({ statusCode: 409, code: 'EVENT_NOT_ACTIVE' });

      const zeroCardAfter = await prisma.card.findUnique({ where: { id: zeroCard.id } });
      expect(zeroCardAfter.balanceCents).toBe(0);
    });
  });

  // =========================================================================
  // 3. BLOQUEIO FAIL-CLOSED EM PRODUÇÃO (GATEWAY_MOCK_MODE / SEGREDOS FRACOS)
  // =========================================================================
  describe('3. Fail-Closed em Produção (env.js)', () => {
    const strongProdEnv = {
      NODE_ENV: 'production',
      isProd: true,
      DATABASE_URL: 'postgresql://user:StrongP4ssw0rd!@db:5432/cortexkerme',
      JWT_SECRET: 'k9X#mP2$vL8@nQ5!wR7&zB3*cF6^hJ4_tY1+uD0',
      TOKEN_ENCRYPTION_KEY: 'a7f3c9e14b8d20659c4e1a7b3d8f0256c4e9a1b3d7f5082e6a4c9b1d3f5e7082',
      GATEWAY_MOCK_MODE: false,
      MP_MOCK_MODE: false,
      WOOVI_APP_ID: 'Q2xpZW50X0lkX1Byb2R1Y2FvX0NvcnRleA==',
      WOOVI_WEBHOOK_SECRET: 'whsec_prod_woovi_9f8e7d6c5b4a3210',
      ASAAS_API_KEY: '$aact_prod_real_api_key_998877665544',
      ASAAS_WEBHOOK_TOKEN: 'asaas_wh_prod_token_8a7b6c5d4e3f2109',
    };

    it('recusa inicialização (fail-closed) se GATEWAY_MOCK_MODE=true ou MP_MOCK_MODE=true em NODE_ENV=production', () => {
      expect(() =>
        assertProductionEnv({ ...strongProdEnv, GATEWAY_MOCK_MODE: true })
      ).toThrow(/fail-closed|GATEWAY_MOCK_MODE/i);

      expect(() =>
        assertProductionEnv({ ...strongProdEnv, MP_MOCK_MODE: true })
      ).toThrow(/fail-closed|MP_MOCK_MODE/i);
    });

    it('recusa segredos fracos ou placeholders de exemplo em NODE_ENV=production e aceita configuração válida', () => {
      expect(() =>
        assertProductionEnv({
          ...strongProdEnv,
          JWT_SECRET: 'dev_only_cortexkerme_jwt_secret_change_in_production_2026',
        })
      ).toThrow(/JWT_SECRET/);

      expect(() =>
        assertProductionEnv({
          ...strongProdEnv,
          TOKEN_ENCRYPTION_KEY:
            '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
        })
      ).toThrow(/TOKEN_ENCRYPTION_KEY/);

      expect(() => assertProductionEnv(strongProdEnv)).not.toThrow();
    });
  });

  // =========================================================================
  // 4. ATAQUES AO CARRINHO DA BARRACA E ESTORNO CONCORRENTE DUPLICADO
  // =========================================================================
  describe('4. Integridade do Carrinho da Barraca e Concorrência em Estornos', () => {
    it('rejeita quantidade negativa, zero, decimal, preço injetado, array vazio/gigante, produto inativo e produto de outra barraca', async () => {
      const tokenOpA1 = await loginAs(app, 'op.a1@alfa.test', 'Segura@2026');

      const badPayloads = [
        // Quantidade negativa
        { items: [{ productId: fx.prodA1Active.id, quantity: -2 }] },
        // Quantidade zero
        { items: [{ productId: fx.prodA1Active.id, quantity: 0 }] },
        // Quantidade decimal
        { items: [{ productId: fx.prodA1Active.id, quantity: 1.5 }] },
        // Array vazio
        { items: [] },
        // Tentativa de injetar preço pelo cliente (.strict())
        { items: [{ productId: fx.prodA1Active.id, quantity: 1, priceCents: 1 }] },
        // Array acima do limite máximo (51 itens)
        {
          items: Array.from({ length: 51 }, () => ({
            productId: fx.prodA1Active.id,
            quantity: 1,
          })),
        },
        // Produto inativo
        { items: [{ productId: fx.prodA1Inactive.id, quantity: 1 }] },
        // Produto pertencente a outra barraca/evento (Org B)
        { items: [{ productId: fx.prodB.id, quantity: 1 }] },
      ];

      for (let i = 0; i < badPayloads.length; i += 1) {
        await request(app)
          .post('/api/stall/charge')
          .set('Authorization', `Bearer ${tokenOpA1}`)
          .send({
            stallId: fx.stallA1.id,
            qrContent: fx.cardA1.publicToken,
            ...badPayloads[i],
            idempotencyKey: `malicious-cart-${i}-${Date.now()}`,
          })
          .expect(400);
      }

      // Saldo do cartão não sofreu nenhuma alteração
      const cardAfter = await prisma.card.findUnique({ where: { id: fx.cardA1.id } });
      expect(cardAfter.balanceCents).toBe(5000);
    });

    it('impede estorno duplicado em requisições concorrentes com chaves de idempotência distintas', async () => {
      const tokenOpA1 = await loginAs(app, 'op.a1@alfa.test', 'Segura@2026');

      // Realiza 1 venda de R$ 10,00 (saldo cai de 5000 para 4000)
      const saleRes = await request(app)
        .post('/api/stall/charge')
        .set('Authorization', `Bearer ${tokenOpA1}`)
        .send({
          stallId: fx.stallA1.id,
          qrContent: fx.cardA1.publicToken,
          items: [{ productId: fx.prodA1Active.id, quantity: 1 }],
          idempotencyKey: 'sale-for-concurrent-reverse-001',
        })
        .expect(200);

      const saleId = saleRes.body.transaction.id;
      expect(saleRes.body.card.remainingBalanceCents).toBe(4000);

      // Dispara 5 tentativas simultâneas de estorno com chaves distintas
      const responses = await Promise.all(
        Array.from({ length: 5 }, (_, idx) =>
          request(app)
            .post(`/api/stall/transactions/${saleId}/reverse`)
            .set('Authorization', `Bearer ${tokenOpA1}`)
            .send({ idempotencyKey: `concurrent-rev-key-${idx}-${Date.now()}` })
        )
      );

      const successes = responses.filter((r) => r.status === 200);
      const conflicts = responses.filter((r) => r.status === 409);

      expect(successes).toHaveLength(1);
      expect(conflicts).toHaveLength(4);

      // Saldo volta exatamente para 5000 (NUNCA 6000 ou 9000!)
      const cardAfter = await prisma.card.findUnique({ where: { id: fx.cardA1.id } });
      expect(cardAfter.balanceCents).toBe(5000);
    });
  });

  // =========================================================================
  // 5. SUPERFÍCIE PCI — BLOQUEIO DE CAMPOS PAN/CVV EXTRAS (ZOD.STRICT)
  // =========================================================================
  describe('5. Proteção PCI no Checkout (zod.strict())', () => {
    it('rejeita campos brutos de cartão (PAN/CVV/expiry) em /checkout, /checkout/quote e /pix', async () => {
      // /checkout com cardNumber e cvv
      await request(app)
        .post(`/api/public/cards/${fx.cardA1.publicToken}/checkout`)
        .send({
          creditAmountCents: 3000,
          paymentMethod: 'CREDIT_CARD',
          creditCardToken: 'tok_asaas_4242_abcdef',
          cvv: '123',
          idempotencyKey: 'pci-strict-checkout-001',
        })
        .expect(400);

      // /checkout/quote com pan extra
      await request(app)
        .post(`/api/public/cards/${fx.cardA1.publicToken}/checkout/quote`)
        .send({
          creditAmountCents: 3000,
          paymentMethod: 'CREDIT_CARD',
          pan: '4111111111111111',
        })
        .expect(400);

      // /pix legado com cardNumber extra
      await request(app)
        .post(`/api/public/cards/${fx.cardA1.publicToken}/pix`)
        .send({
          amountCents: 3000,
          idempotencyKey: 'pci-strict-legacy-pix-001',
          cardNumber: '4111111111111111',
        })
        .expect(400);
    });
  });

  // =========================================================================
  // 6. CSV FORMULA INJECTION E VALIDAÇÃO ANTI-SSRF/TRAVERSAL EM LOOKUPS
  // =========================================================================
  describe('6. CSV Formula Injection e Lookups CNPJ/CEP Malformados', () => {
    it('neutraliza fórmulas maliciosas (=, +, -, @, TAB) no CSV exportado', () => {
      expect(sanitizeCsvCell('=CMD|\' /C calc\'!A0')).toBe('"\'=CMD|\' /C calc\'!A0"');
      expect(sanitizeCsvCell('+1+1')).toBe('"\'+1+1"');
      expect(sanitizeCsvCell('-2+3')).toBe('"\'-2+3"');
      expect(sanitizeCsvCell('@SUM(A1:A10)')).toBe('"\'@SUM(A1:A10)"');
      expect(sanitizeCsvCell('\t=HYPERLINK("http://evil")')).toBe('"\'\t=HYPERLINK(""http://evil"")"');

      const fakeReport = {
        event: {
          name: '=HYPERLINK("https://evil.example","Clique")',
          status: 'CLOSED',
          closedAt: new Date().toISOString(),
          organization: {
            name: '+CMD|\' /C whoami\'!A0',
            document: '11.222.333/0001-81',
          },
        },
        recharges: {
          pixOnlineCount: 1,
          pixOnlineCents: 2000,
          cashCount: 0,
          cashCents: 0,
          posDebitCount: 0,
          posDebitCents: 0,
          posCreditCount: 0,
          posCreditCents: 0,
          totalRechargedCents: 2000,
        },
        stallRanking: [
          {
            stallName: '@SUM(1+1)*cmd|\' /C calc\'!A0',
            salesCount: 1,
            grossSalesCents: 1000,
            reversalsCents: 0,
            netSalesCents: 1000,
          },
        ],
        consumption: {
          grossSalesCents: 1000,
          reversalsCents: 0,
          netConsumedCents: 1000,
        },
        adjustments: {
          refundsPaidCount: 0,
          refundsPaidCents: 0,
          residualDonationsCount: 1,
          residualDonationsCents: 1000,
        },
        cards: { activeCardsCount: 0, circulatingBalanceCents: 0 },
        fees: {
          onlineFeePercent: 400,
          physicalFeePercent: 300,
          onlineSplitFeeCents: 80,
          physicalFeeToInvoiceCents: 0,
          totalCortexFeeCents: 80,
          netInstitutionRevenueCents: 1920,
        },
      };

      const csv = generateFinancialReportCsv(fakeReport);
      expect(csv).toContain('"\'=HYPERLINK(""https://evil.example"",""Clique"")"');
      expect(csv).toContain('"\'+CMD|\' /C whoami\'!A0"');
      expect(csv).toContain('"\'@SUM(1+1)*cmd|\' /C calc\'!A0"');
      expect(csv).not.toContain('";=HYPERLINK');
    });

    it('rejeita CNPJ e CEP malformados, path traversal ou SSRF antes de qualquer fetch externo', async () => {
      const tokenAdminA1 = await loginAs(app, 'admin.a1@alfa.test', 'Segura@2026');
      let fetchCalled = false;
      const failIfCalledFetch = async () => {
        fetchCalled = true;
        throw new Error('Fetch externo não deveria ter sido chamado!');
      };

      // Traversal / SSRF direto nos serviços
      for (const badCnpj of [
        '../../11222333000181',
        '11222333000181?foo=bar',
        '11222333000181#frag',
        'http://169.254.169.254/latest',
        'abc11222333000181',
      ]) {
        await expect(
          lookupCnpj(badCnpj, { fetchImpl: failIfCalledFetch })
        ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_CNPJ' });
      }

      for (const badCep of ['../01001000', '01001000?x=1', '0100100a', '123']) {
        await expect(
          lookupCep(badCep, { fetchImpl: failIfCalledFetch })
        ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_CEP' });
      }

      expect(fetchCalled).toBe(false);

      // Também valida via endpoints HTTP autenticados
      await request(app)
        .get('/api/admin/lookup/cnpj/abc11222333000181')
        .set('Authorization', `Bearer ${tokenAdminA1}`)
        .expect(400);

      await request(app)
        .get('/api/admin/lookup/cep/0100100a')
        .set('Authorization', `Bearer ${tokenAdminA1}`)
        .expect(400);
    });
  });

  // =========================================================================
  // 7. AUTO-CADASTRO PÚBLICO COM CNPJ OBRIGATÓRIO (/api/auth/register)
  // =========================================================================
  describe('7. Auto-Cadastro Público com CNPJ Obrigatório, Termo Legal e Isolamento', () => {
    it('cria organização + EVENT_ADMIN + evento inicial + LegalAcceptance imutável (SHA-256/IP/UA) e isola multi-tenant', async () => {
      const termsRes = await request(app)
        .get('/api/public/legal/terms/INSTITUTION_TERMS')
        .expect(200);
      expect(termsRes.body.document.hashSha256).toMatch(/^[0-9a-f]{64}$/);

      const regRes = await request(app)
        .post('/api/auth/register')
        .set('User-Agent', 'CortexAuditBrowser/1.0')
        .send({
          cnpj: '27.865.757/0001-02',
          organizationName: 'Associação Beneficente Esperança',
          eventName: 'Quermesse da Esperança 2026',
          name: 'Carlos Tesoureiro',
          email: 'carlos@esperanca.org.br',
          phone: '(11) 98765-4321',
          password: 'SenhaForte2026',
          acceptedTerms: true,
          termsVersion: termsRes.body.document.version,
        })
        .expect(201);

      expect(regRes.body.token).toBeTruthy();
      expect(regRes.body.user.role).toBe('EVENT_ADMIN');
      expect(regRes.body.user.organization.document).toBe('27.865.757/0001-02');
      expect(regRes.body.event.name).toBe('Quermesse da Esperança 2026');
      expect(regRes.body.event.status).toBe('ACTIVE');
      expect(regRes.body.legalAcceptance.documentHashSha256).toBe(
        termsRes.body.document.hashSha256
      );

      // Confirma evidência gravada no banco (LegalAcceptance) com CNPJ, email, IP, UA e hash SHA-256
      const savedAcceptances = await prisma.legalAcceptance.findMany({
        where: { organizationId: regRes.body.user.organizationId },
      });
      expect(savedAcceptances).toHaveLength(1);
      expect(savedAcceptances[0].documentType).toBe('INSTITUTION_TERMS');
      expect(savedAcceptances[0].signerDocument).toBe('27.865.757/0001-02');
      expect(savedAcceptances[0].signerEmail).toBe('carlos@esperanca.org.br');
      expect(savedAcceptances[0].userAgent).toBe('CortexAuditBrowser/1.0');
      expect(savedAcceptances[0].documentHashSha256).toBe(termsRes.body.document.hashSha256);

      const newToken = regRes.body.token;

      // Consulta própria dos aceites legais em /api/admin/organizations/:orgId/legal-acceptances funciona, mas de Org A -> 403
      const ownLegalRes = await request(app)
        .get(`/api/admin/organizations/${regRes.body.user.organizationId}/legal-acceptances`)
        .set('Authorization', `Bearer ${newToken}`)
        .expect(200);
      expect(ownLegalRes.body.acceptances).toHaveLength(1);

      await request(app)
        .get(`/api/admin/organizations/${fx.orgA.id}/legal-acceptances`)
        .set('Authorization', `Bearer ${newToken}`)
        .expect(403);

      // Autentica normalmente em /api/auth/me e enxerga apenas seu próprio evento
      const meRes = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${newToken}`)
        .expect(200);
      expect(meRes.body.user.email).toBe('carlos@esperanca.org.br');

      const eventsRes = await request(app)
        .get('/api/admin/events')
        .set('Authorization', `Bearer ${newToken}`)
        .expect(200);
      expect(eventsRes.body.events).toHaveLength(1);
      expect(eventsRes.body.events[0].id).toBe(regRes.body.event.id);

      // Isolamento cross-tenant: recém-cadastrado NÃO acessa evento da Org A -> 403
      await request(app)
        .get(`/api/admin/events/${fx.eventA1.id}/dashboard`)
        .set('Authorization', `Bearer ${newToken}`)
        .expect(403);

      // Tentativa de cadastrar novamente o mesmo CNPJ (mesmo sem pontuação) -> 409 REGISTRATION_CONFLICT
      const dupCnpjRes = await request(app)
        .post('/api/auth/register')
        .send({
          cnpj: '27865757000102',
          organizationName: 'Clone Esperança',
          name: 'Outro Usuario',
          email: 'outro@esperanca.org.br',
          password: 'SenhaForte2026',
          acceptedTerms: true,
        })
        .expect(409);
      expect(dupCnpjRes.body.error.code).toBe('REGISTRATION_CONFLICT');
    });

    it('rejeita cadastro sem aceite dos termos, versão obsoleta, CPF, CNPJ inválido, senha fraca e escalação de privilégio', async () => {
      // 0a) Sem acceptedTerms -> 400
      await request(app)
        .post('/api/auth/register')
        .send({
          cnpj: '27.865.757/0001-02',
          organizationName: 'Sem Termo',
          name: 'Fulano',
          email: 'semtermo@teste.com',
          password: 'SenhaForte2026',
        })
        .expect(400);

      // 0b) Versão obsoleta dos termos -> 409 TERMS_VERSION_OUTDATED
      const outdatedRes = await request(app)
        .post('/api/auth/register')
        .send({
          cnpj: '27.865.757/0001-02',
          organizationName: 'Versao Antiga',
          name: 'Fulano',
          email: 'antiga@teste.com',
          password: 'SenhaForte2026',
          acceptedTerms: true,
          termsVersion: '0.1.0-old',
        })
        .expect(409);
      expect(outdatedRes.body.error.code).toBe('TERMS_VERSION_OUTDATED');

      // 1) CPF ao invés de CNPJ -> 400
      await request(app)
        .post('/api/auth/register')
        .send({
          cnpj: '529.982.247-25',
          organizationName: 'Pessoa Fisica',
          name: 'Fulano',
          email: 'pf@teste.com',
          password: 'SenhaForte2026',
          acceptedTerms: true,
        })
        .expect(400);

      // 2) CNPJ com dígitos verificadores inválidos -> 400 INVALID_CNPJ
      const badCnpj = await request(app)
        .post('/api/auth/register')
        .send({
          cnpj: '12.345.678/0001-99',
          organizationName: 'Empresa Fake',
          name: 'Fulano',
          email: 'fake@teste.com',
          password: 'SenhaForte2026',
          acceptedTerms: true,
        })
        .expect(400);
      expect(badCnpj.body.error.code).toBe('INVALID_CNPJ');

      // 3) Senha fraca (sem maiúscula/número) -> 400
      await request(app)
        .post('/api/auth/register')
        .send({
          cnpj: '27.865.757/0001-02',
          organizationName: 'Org Teste',
          name: 'Fulano',
          email: 'fraca@teste.com',
          password: 'password',
          acceptedTerms: true,
        })
        .expect(400);

      // 4) Mass assignment / escalação de privilégio (role: SUPER_ADMIN) bloqueada por .strict() -> 400
      await request(app)
        .post('/api/auth/register')
        .send({
          cnpj: '27.865.757/0001-02',
          organizationName: 'Org Escalada',
          name: 'Atacante',
          email: 'atacante@teste.com',
          password: 'SenhaForte2026',
          acceptedTerms: true,
          role: 'SUPER_ADMIN',
        })
        .expect(400);

      // 5) Lookup público de CNPJ malformado -> 400
      await request(app).get('/api/auth/lookup/cnpj/abc12345678901').expect(400);
    });

    it('exige aceite do participante no checkout /c/:publicToken e registra LegalAcceptance vinculada ao PaymentIntent', async () => {
      // Sem acceptedTerms -> 400
      await request(app)
        .post(`/api/public/cards/${fx.cardA1.publicToken}/checkout`)
        .send({
          creditAmountCents: 2000,
          paymentMethod: 'PIX',
          idempotencyKey: 'participant-no-terms-001',
        })
        .expect(400);

      // Com acceptedTerms: true -> 201 + grava registro PARTICIPANT_RECHARGE_TERMS no banco
      const okRes = await request(app)
        .post(`/api/public/cards/${fx.cardA1.publicToken}/checkout`)
        .set('User-Agent', 'ParticipantPhone/2.0')
        .send({
          creditAmountCents: 2000,
          paymentMethod: 'PIX',
          idempotencyKey: 'participant-with-terms-001',
          acceptedTerms: true,
        })
        .expect(201);

      expect(okRes.body.legalAcceptance.documentHashSha256).toMatch(/^[0-9a-f]{64}$/);

      const saved = await prisma.legalAcceptance.findMany({
        where: { paymentIntentId: okRes.body.paymentIntent.id },
      });
      expect(saved).toHaveLength(1);
      expect(saved[0].documentType).toBe('PARTICIPANT_RECHARGE_TERMS');
      expect(saved[0].cardId).toBe(fx.cardA1.id);
      expect(saved[0].userAgent).toBe('ParticipantPhone/2.0');
      expect(saved[0].metadataJson.creditAmountCents).toBe(2000);
      expect(saved[0].metadataJson.convenienceFeeCents).toBe(50);
    });
  });
});
