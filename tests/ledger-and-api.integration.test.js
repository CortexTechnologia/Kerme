import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';

import appModule from '../src/app.js';
import cryptoModule from '../src/lib/crypto.js';
import ledgerService from '../src/services/ledgerService.js';
import mpService from '../src/services/mercadoPagoService.js';
import inMemoryHelper from './helpers/inMemoryPrisma.js';

const { createApp } = appModule;
const {
  encryptToken,
  decryptToken,
  generatePublicToken,
  buildMercadoPagoSignature,
} = cryptoModule;
const { calculateFeeCents, reverseStallSale } = ledgerService;
const {
  createOAuthStateToken,
  handleOAuthCallback,
  createPixRechargeIntent,
  processMercadoPagoWebhook,
} = mpService;
const { createInMemoryPrisma } = inMemoryHelper;

describe('CortexKerme — Testes Integrados Financeiros, Concorrência e Multi-Tenant', () => {
  let prisma;
  let app;
  let fixture;

  beforeEach(async () => {
    process.env.NODE_ENV = 'test';
    prisma = createInMemoryPrisma();
    app = createApp({ prisma });

    const passHash = await bcrypt.hash('Senha@123', 4);

    const superAdmin = await prisma.user.create({
      data: {
        name: 'Master Cortex',
        email: 'master@cortex.com',
        passwordHash: passHash,
        role: 'SUPER_ADMIN',
        active: true,
      },
    });

    const orgA = await prisma.organization.create({
      data: {
        name: 'Paróquia São Pedro',
        document: '11.222.333/0001-44',
      },
    });

    const orgB = await prisma.organization.create({
      data: {
        name: 'Paróquia Outra Cidade',
        document: '99.888.777/0001-66',
      },
    });

    const eventA = await prisma.event.create({
      data: {
        organizationId: orgA.id,
        name: 'Quermesse São Pedro 2026',
        slug: 'quermesse-sao-pedro-2026',
        status: 'ACTIVE',
        onlineFeePercent: 400, // 4,00%
        physicalFeePercent: 300, // 3,00%
        allowRefunds: true,
        minRechargeCents: 500,
      },
    });

    const eventB = await prisma.event.create({
      data: {
        organizationId: orgB.id,
        name: 'Festa Isolada Org B',
        slug: 'festa-org-b',
        status: 'ACTIVE',
        onlineFeePercent: 400,
        physicalFeePercent: 200,
        allowRefunds: false,
        minRechargeCents: 500,
      },
    });

    const adminA = await prisma.user.create({
      data: {
        organizationId: orgA.id,
        eventId: eventA.id,
        name: 'Tesoureiro Org A',
        email: 'admin@org-a.com',
        passwordHash: passHash,
        role: 'EVENT_ADMIN',
        active: true,
      },
    });

    const cashierA = await prisma.user.create({
      data: {
        organizationId: orgA.id,
        eventId: eventA.id,
        name: 'Caixa 01',
        email: 'caixa@org-a.com',
        passwordHash: passHash,
        role: 'CASHIER',
        active: true,
      },
    });

    const stallPastel = await prisma.stall.create({
      data: {
        eventId: eventA.id,
        name: 'Barraca do Pastel',
        active: true,
      },
    });

    const prodPastel = await prisma.product.create({
      data: {
        stallId: stallPastel.id,
        name: 'Pastel Especial',
        priceCents: 1200, // R$ 12,00
        active: true,
        sortOrder: 1,
      },
    });

    const prodRefri = await prisma.product.create({
      data: {
        stallId: stallPastel.id,
        name: 'Refrigerante',
        priceCents: 600, // R$ 6,00
        active: true,
        sortOrder: 2,
      },
    });

    const stallOp = await prisma.user.create({
      data: {
        organizationId: orgA.id,
        eventId: eventA.id,
        name: 'Operador Pastel',
        email: 'pastel@org-a.com',
        passwordHash: passHash,
        role: 'STALL_OPERATOR',
        active: true,
      },
    });

    await prisma.stallOperator.create({
      data: {
        userId: stallOp.id,
        stallId: stallPastel.id,
      },
    });

    const card1 = await prisma.card.create({
      data: {
        eventId: eventA.id,
        publicToken: generatePublicToken(),
        shortCode: 'KRM-2001',
        balanceCents: 0,
        status: 'ACTIVE',
      },
    });

    const card2 = await prisma.card.create({
      data: {
        eventId: eventA.id,
        publicToken: generatePublicToken(),
        shortCode: 'KRM-2002',
        balanceCents: 0,
        status: 'ACTIVE',
      },
    });

    const card3 = await prisma.card.create({
      data: {
        eventId: eventA.id,
        publicToken: generatePublicToken(),
        shortCode: 'KRM-2003',
        balanceCents: 0,
        status: 'ACTIVE',
      },
    });

    fixture = {
      superAdmin,
      orgA,
      orgB,
      eventA,
      eventB,
      adminA,
      cashierA,
      stallPastel,
      prodPastel,
      prodRefri,
      stallOp,
      card1,
      card2,
      card3,
    };
  });

  async function loginAs(email) {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email, password: 'Senha@123' })
      .expect(200);
    return res.body.token;
  }

  it('GET /health retorna HTTP 200 quando banco conectado e HTTP 503 se desconectado', async () => {
    const okRes = await request(app).get('/health').expect(200);
    expect(okRes.body.status).toBe('ok');
    expect(okRes.body.database).toBe('connected');
    expect(okRes.body.timestamp).toBeTruthy();

    prisma.setHealthy(false);
    const failRes = await request(app).get('/health').expect(503);
    expect(failRes.body.database).toBe('disconnected');
  });

  it('impõe RBAC, isolamento Multi-Tenant entre organizações e bloqueia JWT de usuário inativado', async () => {
    const adminToken = await loginAs('admin@org-a.com');

    // EVENT_ADMIN da Org A não pode acessar dashboard do Evento da Org B
    await request(app)
      .get(`/api/admin/events/${fixture.eventB.id}/dashboard`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(403);

    // EVENT_ADMIN não pode acessar rotas /api/master
    await request(app)
      .get('/api/master/overview')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(403);

    // Se o usuário for inativado no banco, o JWT existente é recusado imediatamente
    await prisma.user.update({
      where: { id: fixture.adminA.id },
      data: { active: false },
    });

    await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(401);
  });

  it('impede saldo negativo sob tentativas concorrentes simultâneas de débito no mesmo cartão', async () => {
    // Abastece o cartão KRM-2001 com R$ 25,00 (2500 centavos)
    await prisma.card.update({
      where: { id: fixture.card1.id },
      data: { balanceCents: 2500 },
    });

    const stallToken = await loginAs('pastel@org-a.com');

    // Dispara 10 cobranças concorrentes simultâneas de R$ 12,00 (1200 centavos) cada no mesmo cartão!
    // Apenas 2 podem aprovar (2 * 1200 = 2400 centavos); 8 devem falhar com 422 INSUFFICIENT_BALANCE.
    const concurrentAttempts = Array.from({ length: 10 }, (_, idx) =>
      request(app)
        .post('/api/stall/charge')
        .set('Authorization', `Bearer ${stallToken}`)
        .send({
          stallId: fixture.stallPastel.id,
          qrContent: `https://kerme.cortextechnologia.com.br/c/${fixture.card1.publicToken}`,
          items: [{ productId: fixture.prodPastel.id, quantity: 1 }],
          idempotencyKey: `concurrent-debit-${idx}-${Date.now()}`,
        })
    );

    const responses = await Promise.all(concurrentAttempts);

    const approved = responses.filter((r) => r.status === 200);
    const rejected = responses.filter((r) => r.status === 422);

    expect(approved).toHaveLength(2);
    expect(rejected).toHaveLength(8);

    // Verifica mensagem e metadados exatos de saldo insuficiente
    for (const rej of rejected) {
      expect(rej.body.error.code).toBe('INSUFFICIENT_BALANCE');
      expect(rej.body.error.details.missingCents).toBeGreaterThan(0);
    }

    const updatedCard = await prisma.card.findUnique({
      where: { id: fixture.card1.id },
    });

    // Saldo final exato: 2500 - 2400 = 100 centavos (R$ 1,00), NUNCA negativo!
    expect(updatedCard.balanceCents).toBe(100);

    const debitTxs = await prisma.transaction.findMany({
      where: { cardId: fixture.card1.id, type: 'DEBIT_SALE' },
    });
    expect(debitTxs).toHaveLength(2);

    // Verifica que os dois snapshots de balanceAfterCents são consistentes (1300 e 100)
    const balancesAfter = debitTxs.map((t) => t.balanceAfterCents).sort((a, b) => b - a);
    expect(balancesAfter).toEqual([1300, 100]);
  });

  it('garante idempotência estrita em cobranças de barraca duplicadas (sequenciais e simultâneas)', async () => {
    await prisma.card.update({
      where: { id: fixture.card1.id },
      data: { balanceCents: 3000 },
    });

    const stallToken = await loginAs('pastel@org-a.com');
    const sharedIdempotencyKey = 'retry-wifi-stall-charge-uuid-001';

    const payload = {
      stallId: fixture.stallPastel.id,
      qrContent: fixture.card1.publicToken,
      items: [{ productId: fixture.prodPastel.id, quantity: 1 }], // 1200 centavos
      idempotencyKey: sharedIdempotencyKey,
    };

    // Duas requisições simultâneas + uma terceira tentativa sequencial com a mesma chave
    const [res1, res2] = await Promise.all([
      request(app)
        .post('/api/stall/charge')
        .set('Authorization', `Bearer ${stallToken}`)
        .send(payload),
      request(app)
        .post('/api/stall/charge')
        .set('Authorization', `Bearer ${stallToken}`)
        .send(payload),
    ]);

    const res3 = await request(app)
      .post('/api/stall/charge')
      .set('Authorization', `Bearer ${stallToken}`)
      .send(payload);

    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);
    expect(res3.status).toBe(200);
    expect(res3.body.idempotent).toBe(true);

    // Cobrou apenas UMA vez (3000 - 1200 = 1800)
    const card = await prisma.card.findUnique({ where: { id: fixture.card1.id } });
    expect(card.balanceCents).toBe(1800);

    const txs = await prisma.transaction.findMany({
      where: { cardId: fixture.card1.id },
    });
    expect(txs).toHaveLength(1);
  });

  it('permite estorno de venda (CHARGE_REVERSAL) em até 5 minutos e bloqueia após 5 minutos ou duplo estorno', async () => {
    await prisma.card.update({
      where: { id: fixture.card1.id },
      data: { balanceCents: 2000 },
    });

    const stallToken = await loginAs('pastel@org-a.com');

    const chargeRes = await request(app)
      .post('/api/stall/charge')
      .set('Authorization', `Bearer ${stallToken}`)
      .send({
        stallId: fixture.stallPastel.id,
        qrContent: fixture.card1.publicToken,
        items: [{ productId: fixture.prodPastel.id, quantity: 1 }],
        idempotencyKey: 'sale-for-reversal-01',
      })
      .expect(200);

    const saleTxId = chargeRes.body.transaction.id;

    // Tentativa fora da janela (> 5 min) é recusada
    const sixMinutesLater = new Date(Date.now() + 6 * 60 * 1000);
    await expect(
      reverseStallSale(prisma, {
        operatorId: fixture.stallOp.id,
        userRole: 'STALL_OPERATOR',
        userOrgId: fixture.orgA.id,
        transactionId: saleTxId,
        idempotencyKey: 'late-reversal-attempt',
        now: sixMinutesLater,
      })
    ).rejects.toMatchObject({ code: 'REVERSAL_WINDOW_EXPIRED' });

    // Dentro dos 5 minutos: estorna com sucesso gerando CHARGE_REVERSAL compensatório
    const revRes = await request(app)
      .post(`/api/stall/transactions/${saleTxId}/reverse`)
      .set('Authorization', `Bearer ${stallToken}`)
      .send({ idempotencyKey: 'valid-reversal-key-1' })
      .expect(200);

    expect(revRes.body.transaction.type).toBe('CHARGE_REVERSAL');
    expect(revRes.body.transaction.referenceTransactionId).toBe(saleTxId);
    expect(revRes.body.card.balanceCents).toBe(2000);

    // Tentativa de estornar a mesma venda uma segunda vez com outra chave é bloqueada
    await request(app)
      .post(`/api/stall/transactions/${saleTxId}/reverse`)
      .set('Authorization', `Bearer ${stallToken}`)
      .send({ idempotencyKey: 'second-reversal-different-key' })
      .expect(409);
  });

  it('executa fluxo OAuth + auto-refresh AES-256-GCM, Pix com Split exato e idempotência de Webhook Mercado Pago', async () => {
    const webhookSecret = 'segredo_webhook_teste_mp';
    const capturedMpRequests = [];

    // Mock da API HTTP do Mercado Pago para validar payloads reais de OAuth, Refresh, Split e Consulta
    const fakeMpFetch = async (url, options = {}) => {
      const bodyObj = options.body ? JSON.parse(options.body) : null;
      capturedMpRequests.push({ url, method: options.method || 'GET', headers: options.headers, body: bodyObj });

      if (url.endsWith('/oauth/token') && bodyObj.grant_type === 'authorization_code') {
        return {
          ok: true,
          async json() {
            return {
              access_token: 'APP_USR-INITIAL-PARISH-TOKEN',
              refresh_token: 'TG-INITIAL-REFRESH-TOKEN',
              user_id: 44556677,
              expires_in: 60, // Expira em 1 min (< margem de 10 min -> forçará auto-refresh!)
            };
          },
        };
      }

      if (url.endsWith('/oauth/token') && bodyObj.grant_type === 'refresh_token') {
        expect(bodyObj.refresh_token).toBe('TG-INITIAL-REFRESH-TOKEN');
        return {
          ok: true,
          async json() {
            return {
              access_token: 'APP_USR-AUTO-REFRESHED-TOKEN',
              refresh_token: 'TG-NEW-REFRESH-TOKEN',
              expires_in: 15552000,
            };
          },
        };
      }

      if (url.endsWith('/v1/payments') && options.method === 'POST') {
        return {
          ok: true,
          async json() {
            return {
              id: 8877665544,
              status: 'pending',
              point_of_interaction: {
                transaction_data: {
                  qr_code: '00020126580014br.gov.bcb.pix-real-split',
                  qr_code_base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
                },
              },
            };
          },
        };
      }

      if (url.includes('/v1/payments/8877665544') && (options.method || 'GET') === 'GET') {
        const createReq = capturedMpRequests.find((r) => r.url.endsWith('/v1/payments'));
        return {
          ok: true,
          async json() {
            return {
              id: 8877665544,
              status: 'approved',
              external_reference: createReq.body.external_reference,
              transaction_amount: 50.0,
            };
          },
        };
      }

      throw new Error(`Unexpected MP fetch URL: ${url}`);
    };

    // 1. OAuth Callback grava tokens criptografados com AES-256-GCM
    const state = createOAuthStateToken({
      organizationId: fixture.orgA.id,
      userId: fixture.adminA.id,
    });

    await handleOAuthCallback(prisma, {
      code: 'mp_auth_code_xyz',
      state,
      fetchImpl: fakeMpFetch,
      mockMode: false,
    });

    const orgInDb = await prisma.organization.findUnique({
      where: { id: fixture.orgA.id },
    });
    expect(orgInDb.mpUserId).toBe('44556677');
    expect(orgInDb.mpAccessTokenEnc).not.toContain('APP_USR-INITIAL-PARISH-TOKEN');
    expect(decryptToken(orgInDb.mpAccessTokenEnc)).toBe('APP_USR-INITIAL-PARISH-TOKEN');

    // 2. Criação do Pix de R$ 50,00 (5000 centavos) renova o token próximo de expirar e envia application_fee de 4,00% (R$ 2,00)
    const pixCreation = await createPixRechargeIntent(prisma, {
      publicToken: fixture.card1.publicToken,
      amountCents: 5000,
      idempotencyKey: 'pix-intent-idem-001',
      fetchImpl: fakeMpFetch,
      mockMode: false,
    });

    expect(pixCreation.paymentIntent.applicationFeeCents).toBe(200); // 4% de 5000 = 200 centavos

    const mpPaymentCall = capturedMpRequests.find((r) => r.url.endsWith('/v1/payments'));
    expect(mpPaymentCall.headers.Authorization).toBe('Bearer APP_USR-AUTO-REFRESHED-TOKEN');
    expect(mpPaymentCall.body.payment_method_id).toBe('pix');
    expect(mpPaymentCall.body.transaction_amount).toBe(50);
    expect(mpPaymentCall.body.application_fee).toBe(2);

    // Idempotência na criação de PaymentIntent
    const pixDuplicate = await createPixRechargeIntent(prisma, {
      publicToken: fixture.card1.publicToken,
      amountCents: 5000,
      idempotencyKey: 'pix-intent-idem-001',
      fetchImpl: fakeMpFetch,
      mockMode: false,
    });
    expect(pixDuplicate.idempotent).toBe(true);
    expect(pixDuplicate.paymentIntent.id).toBe(pixCreation.paymentIntent.id);

    // 3. Webhook com assinatura falsa é rejeitado com 401
    await expect(
      processMercadoPagoWebhook(prisma, {
        headers: {
          'x-signature': 'ts=1700000000,v1=0000000000000000000000000000000000000000000000000000000000000000',
          'x-request-id': 'req-bad',
        },
        body: { type: 'payment', data: { id: '8877665544' } },
        fetchImpl: fakeMpFetch,
        mockMode: false,
        webhookSecret,
      })
    ).rejects.toMatchObject({ statusCode: 401, code: 'INVALID_WEBHOOK_SIGNATURE' });

    // 4. Webhook válido reenviado 5 vezes (concorrentes + sequenciais) credita o cartão ESTRITAMENTE UMA VEZ!
    const xRequestId = 'mp-req-id-999';
    const validSig = buildMercadoPagoSignature({
      dataId: '8877665544',
      xRequestId,
      secret: webhookSecret,
    });

    const webhookCalls = Array.from({ length: 5 }, () =>
      processMercadoPagoWebhook(prisma, {
        headers: {
          'x-signature': validSig,
          'x-request-id': xRequestId,
        },
        body: { type: 'payment', data: { id: '8877665544' } },
        fetchImpl: fakeMpFetch,
        mockMode: false,
        webhookSecret,
      })
    );

    const webhookResults = await Promise.all(webhookCalls);
    expect(webhookResults.every((r) => r.approved === true)).toBe(true);

    const creditedCard = await prisma.card.findUnique({
      where: { id: fixture.card1.id },
    });
    expect(creditedCard.balanceCents).toBe(5000);

    const pixTxs = await prisma.transaction.findMany({
      where: { cardId: fixture.card1.id, type: 'CREDIT_PIX' },
    });
    expect(pixTxs).toHaveLength(1);
  });

  it('opera turno completo de Caixa (recargas, reembolso, bloqueio/transferência de cartão perdido) e fechamento com RESIDUAL_DONATION e cálculo exato de taxas', async () => {
    const cashierToken = await loginAs('caixa@org-a.com');
    const stallToken = await loginAs('pastel@org-a.com');
    const adminToken = await loginAs('admin@org-a.com');
    const masterToken = await loginAs('master@cortex.com');

    // 1. Caixa abre turno com R$ 100,00 (10000 centavos) de fundo de troco
    const openRes = await request(app)
      .post('/api/cashier/sessions/open')
      .set('Authorization', `Bearer ${cashierToken}`)
      .send({ openingFloatCents: 10000 })
      .expect(201);

    const sessionId = openRes.body.session.id;

    // 2. Recargas Físicas:
    // - Cartão 1: R$ 50,00 em Dinheiro (5000)
    // - Cartão 2: R$ 40,00 em Maquininha Débito (4000)
    // - Cartão 2: R$ 10,00 em Maquininha Crédito (1000)
    // Total Físico Recarregado = R$ 100,00 (10000 centavos) -> Comissão Física 3,00% = 300 centavos (R$ 3,00)
    await request(app)
      .post('/api/cashier/recharge')
      .set('Authorization', `Bearer ${cashierToken}`)
      .send({
        cashierSessionId: sessionId,
        cardIdentifier: 'KRM-2001',
        amountCents: 5000,
        method: 'CASH',
        holderName: 'José da Silva',
        idempotencyKey: 'cash-rec-1',
      })
      .expect(200);

    await request(app)
      .post('/api/cashier/recharge')
      .set('Authorization', `Bearer ${cashierToken}`)
      .send({
        cashierSessionId: sessionId,
        cardIdentifier: 'KRM-2002',
        amountCents: 4000,
        method: 'POS_DEBIT',
        idempotencyKey: 'debit-rec-2',
      })
      .expect(200);

    await request(app)
      .post('/api/cashier/recharge')
      .set('Authorization', `Bearer ${cashierToken}`)
      .send({
        cashierSessionId: sessionId,
        cardIdentifier: 'KRM-2002',
        amountCents: 1000,
        method: 'POS_CREDIT',
        idempotencyKey: 'credit-rec-2',
      })
      .expect(200);

    // 3. Recarga Pix Online no Cartão 1: R$ 25,50 (2550 centavos) em modo Mock
    // Comissão Online Split 4,00% de 2550 = Math.round(2550 * 400 / 10000) = 102 centavos (R$ 1,02)
    const pixRes = await request(app)
      .post(`/api/public/cards/${fixture.card1.publicToken}/pix`)
      .send({
        amountCents: 2550,
        idempotencyKey: 'public-pix-2550',
      })
      .expect(201);

    await request(app)
      .post(
        `/api/public/cards/${fixture.card1.publicToken}/pix/${pixRes.body.paymentIntent.id}/mock-approve`
      )
      .expect(200);

    // Cartão 1 agora tem 5000 + 2550 = 7550 centavos.
    // 4. José perde o Cartão 1 (KRM-2001): Caixa bloqueia KRM-2001 e transfere atomicamente 7550 para KRM-2003
    const transferRes = await request(app)
      .post('/api/cashier/transfer')
      .set('Authorization', `Bearer ${cashierToken}`)
      .send({
        cashierSessionId: sessionId,
        sourceCardIdentifier: 'KRM-2001',
        targetCardIdentifier: 'KRM-2003',
        idempotencyKey: 'transfer-lost-card-1',
      })
      .expect(200);

    expect(transferRes.body.sourceCard.status).toBe('BLOCKED');
    expect(transferRes.body.sourceCard.balanceCents).toBe(0);
    expect(transferRes.body.targetCard.balanceCents).toBe(7550);

    // Tentativa de cobrar no cartão bloqueado KRM-2001 falha com 409 CARD_NOT_ACTIVE
    await request(app)
      .post('/api/stall/charge')
      .set('Authorization', `Bearer ${stallToken}`)
      .send({
        stallId: fixture.stallPastel.id,
        qrContent: fixture.card1.publicToken,
        items: [{ productId: fixture.prodRefri.id, quantity: 1 }],
        idempotencyKey: 'charge-blocked-card',
      })
      .expect(409);

    // 5. Consumo nas Barracas:
    // - Cartão 3 (novo cartão de José) compra 2x Pastel (2400) + 1x Refri (600) = 3000 -> sobra 4550
    // - Cartão 2 (saldo 5000) compra 3x Pastel (3600) -> sobra 1400
    await request(app)
      .post('/api/stall/charge')
      .set('Authorization', `Bearer ${stallToken}`)
      .send({
        stallId: fixture.stallPastel.id,
        qrContent: fixture.card3.publicToken,
        items: [
          { productId: fixture.prodPastel.id, quantity: 2 },
          { productId: fixture.prodRefri.id, quantity: 1 },
        ],
        idempotencyKey: 'sale-card3-1',
      })
      .expect(200);

    await request(app)
      .post('/api/stall/charge')
      .set('Authorization', `Bearer ${stallToken}`)
      .send({
        stallId: fixture.stallPastel.id,
        qrContent: fixture.card2.publicToken,
        items: [{ productId: fixture.prodPastel.id, quantity: 3 }],
        idempotencyKey: 'sale-card2-1',
      })
      .expect(200);

    // 6. Reembolso parcial no Caixa para o Cartão 3: saca R$ 20,00 (2000 centavos) -> sobra 2550 no Cartão 3
    await request(app)
      .post('/api/cashier/refund')
      .set('Authorization', `Bearer ${cashierToken}`)
      .send({
        cashierSessionId: sessionId,
        cardIdentifier: 'KRM-2003',
        amountCents: 2000,
        idempotencyKey: 'refund-card3-2000',
      })
      .expect(200);

    // 7. Fechamento do Turno de Caixa:
    // Esperado em dinheiro na gaveta = 10000 (troco) + 5000 (recarga cash) - 2000 (reembolso) = 13000 centavos
    const closeShiftRes = await request(app)
      .post(`/api/cashier/sessions/${sessionId}/close`)
      .set('Authorization', `Bearer ${cashierToken}`)
      .send({
        countedCashCents: 13000,
        notes: 'Caixa conferido sem diferenças',
      })
      .expect(200);

    expect(closeShiftRes.body.metrics.expectedCashInDrawerCents).toBe(13000);
    expect(closeShiftRes.body.metrics.expectedPosTotalCents).toBe(5000);
    expect(closeShiftRes.body.metrics.differenceCents).toBe(0);

    // 8. Encerramento Oficial do Evento com conversão atômica de saldos residuais em RESIDUAL_DONATION:
    // Saldos residuais antes do fechamento:
    // - Cartão 2: 1400 centavos
    // - Cartão 3: 2550 centavos
    // Total a converter em RESIDUAL_DONATION = 3950 centavos (2 cartões)
    const closeEventRes = await request(app)
      .post(`/api/admin/events/${fixture.eventA.id}/close`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        confirmStep1: true,
        confirmPhrase: 'ENCERRAR',
      })
      .expect(200);

    expect(closeEventRes.body.closure.donatedCardsCount).toBe(2);
    expect(closeEventRes.body.closure.totalDonatedCents).toBe(3950);

    const report = closeEventRes.body.report;
    expect(report.event.status).toBe('CLOSED');
    expect(report.recharges.pixOnlineCents).toBe(2550);
    expect(report.recharges.totalPhysicalRechargedCents).toBe(10000);
    expect(report.recharges.totalRechargedCents).toBe(12550);
    expect(report.consumption.netConsumedCents).toBe(6600);
    expect(report.adjustments.refundsPaidCents).toBe(2000);
    expect(report.adjustments.residualDonationsCents).toBe(3950);
    expect(report.cards.circulatingBalanceCents).toBe(0);
    expect(report.cards.isLedgerBalanced).toBe(true);

    // Validação matemática exata das comissões CortexKerme:
    // Online Split: 4,00% de 2550 = 102 centavos
    // Físico Pós-Evento: 3,00% de 10000 = 300 centavos
    // Total CortexKerme = 402 centavos
    expect(calculateFeeCents(2550, 400)).toBe(102);
    expect(calculateFeeCents(10000, 300)).toBe(300);
    expect(report.fees.onlineSplitFeeCents).toBe(102);
    expect(report.fees.physicalFeeToInvoiceCents).toBe(300);
    expect(report.fees.totalCortexFeeCents).toBe(402);

    // Exportação CSV do Relatório de Prestação de Contas
    const csvRes = await request(app)
      .get(`/api/admin/events/${fixture.eventA.id}/report.csv`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(csvRes.text).toContain('RELATÓRIO DE PRESTAÇÃO DE CONTAS');
    expect(csvRes.text).toContain('39,50'); // Doações residuais R$ 39,50

    // Painel Financeiro Global Master reflete exatamente os mesmos valores
    const masterRes = await request(app)
      .get('/api/master/overview')
      .set('Authorization', `Bearer ${masterToken}`)
      .expect(200);

    expect(masterRes.body.totals.globalOnlineVolumeCents).toBe(2550);
    expect(masterRes.body.totals.globalPhysicalVolumeCents).toBe(10000);
    expect(masterRes.body.totals.globalSplitReceivedCents).toBe(102);
    expect(masterRes.body.totals.globalPhysicalToInvoiceCents).toBe(300);

    // Cardápio público (/menu) retorna barracas e produtos ativos do evento sem exigir login
    const menuRes = await request(app)
      .get(`/api/public/cards/${fixture.card3.publicToken}/menu`)
      .expect(200);
    expect(menuRes.body.stalls).toHaveLength(1);
    expect(menuRes.body.stalls[0].name).toBe('Barraca do Pastel');
    expect(menuRes.body.stalls[0].products).toHaveLength(2);
    expect(menuRes.body.stalls[0].minPriceCents).toBe(600);

    // Novas vendas após fechamento do evento estão travadas
    await request(app)
      .post('/api/stall/charge')
      .set('Authorization', `Bearer ${stallToken}`)
      .send({
        stallId: fixture.stallPastel.id,
        qrContent: fixture.card3.publicToken,
        items: [{ productId: fixture.prodRefri.id, quantity: 1 }],
        idempotencyKey: 'blocked-after-event-close',
      })
      .expect(409);
  });
});
