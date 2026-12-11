import { describe, expect, it } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';

import appModule from '../src/app.js';
import ledgerService from '../src/services/ledgerService.js';
import inMemoryHelper from './helpers/inMemoryPrisma.js';

const { createApp } = appModule;
const { calculateFeeCents } = ledgerService;
const { createInMemoryPrisma } = inMemoryHelper;

describe('Cálculo Exato de Comissões (Split Online e Fatura Física) e Segurança HTTP', () => {
  it('calcula exatamente em centavos inteiros as comissões em basis points com arredondamento simétrico', () => {
    // 4,00% (400 bp) sobre R$ 50,00 (5000) = R$ 2,00 (200)
    expect(calculateFeeCents(5000, 400)).toBe(200);

    // 4,00% (400 bp) sobre R$ 15,33 (1533) = 61,32 -> 61 centavos
    expect(calculateFeeCents(1533, 400)).toBe(61);

    // 4,00% (400 bp) sobre R$ 15,38 (1538) = 61,52 -> 62 centavos
    expect(calculateFeeCents(1538, 400)).toBe(62);

    // 2,50% (250 bp) sobre R$ 1.234,56 (123456) = 3086,4 -> 3086 centavos (R$ 30,86)
    expect(calculateFeeCents(123456, 250)).toBe(3086);

    // 3,00% (300 bp) sobre R$ 18.500,00 (1850000) = 55500 centavos (R$ 555,00)
    expect(calculateFeeCents(1850000, 300)).toBe(55500);

    // Taxa isenta (0 bp)
    expect(calculateFeeCents(10000, 0)).toBe(0);
  });

  it('rejeita payloads acima de 100kb com HTTP 413 e gera lotes de cartões QR Code únicos', async () => {
    const prisma = createInMemoryPrisma();
    const app = createApp({ prisma });

    const passHash = await bcrypt.hash('Admin@123', 4);
    const org = await prisma.organization.create({
      data: { name: 'Paróquia Matriz', document: '12.345.678/0001-01' },
    });
    const event = await prisma.event.create({
      data: {
        organizationId: org.id,
        name: 'Festa da Padroeira',
        slug: 'festa-padroeira',
        status: 'ACTIVE',
      },
    });
    await prisma.user.create({
      data: {
        organizationId: org.id,
        eventId: event.id,
        name: 'Admin Matriz',
        email: 'admin@matriz.org',
        passwordHash: passHash,
        role: 'EVENT_ADMIN',
        active: true,
      },
    });

    // Payload > 100kb bloqueado
    const hugeString = 'x'.repeat(120 * 1024);
    const largeRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'a@b.com', password: hugeString })
      .expect(413);
    expect(largeRes.body.error.code).toBe('PAYLOAD_TOO_LARGE');

    // Geração de lote de 50 cartões QR Code únicos
    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'admin@matriz.org', password: 'Admin@123' })
      .expect(200);

    const batchRes = await request(app)
      .post(`/api/admin/events/${event.id}/cards/batch`)
      .set('Authorization', `Bearer ${loginRes.body.token}`)
      .send({ quantity: 50, prefix: 'KRM', batchCode: 'LOTE-A4-TEST' })
      .expect(201);

    expect(batchRes.body.count).toBe(50);
    const uniqueTokens = new Set(batchRes.body.cards.map((c) => c.publicToken));
    const uniqueShorts = new Set(batchRes.body.cards.map((c) => c.shortCode));
    expect(uniqueTokens.size).toBe(50);
    expect(uniqueShorts.size).toBe(50);
  });
});
