'use strict';

require('dotenv').config();
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();

function generatePublicToken() {
  return crypto.randomBytes(16).toString('base64url');
}

async function main() {
  const isProd = process.env.NODE_ENV === 'production';
  const superAdminName = process.env.SUPER_ADMIN_NAME || 'Cortex Technologia Master';
  const superAdminEmail = (
    process.env.SUPER_ADMIN_EMAIL ||
    (isProd ? '' : 'master@cortextechnologia.com.br')
  )
    .trim()
    .toLowerCase();
  const superAdminPass =
    process.env.SUPER_ADMIN_PASS || (isProd ? '' : 'Master@2026!');

  if (!superAdminEmail || !superAdminPass) {
    throw new Error(
      'SUPER_ADMIN_EMAIL e SUPER_ADMIN_PASS são obrigatórios para executar o seed em produção.'
    );
  }

  const superPasswordHash = await bcrypt.hash(superAdminPass, 12);

  const superAdmin = await prisma.user.upsert({
    where: { email: superAdminEmail },
    update: {
      name: superAdminName,
      passwordHash: superPasswordHash,
      role: 'SUPER_ADMIN',
      active: true,
    },
    create: {
      name: superAdminName,
      email: superAdminEmail,
      passwordHash: superPasswordHash,
      role: 'SUPER_ADMIN',
      active: true,
    },
  });

  console.log(`[Seed] SUPER_ADMIN garantido: ${superAdmin.email}`);

  const shouldSeedDemo =
    process.env.SEED_DEMO_DATA === 'true' ||
    (!isProd && process.env.SEED_DEMO_DATA !== 'false');

  if (!shouldSeedDemo) {
    console.log('[Seed] SEED_DEMO_DATA desativado. Concluído.');
    return;
  }

  console.log('[Seed] Criando dados de demonstração (Organização, Evento, Barracas, Produtos e 5 Cartões)...');

  let org = await prisma.organization.findFirst({
    where: { document: '12.345.678/0001-90' },
  });

  if (!org) {
    org = await prisma.organization.create({
      data: {
        name: 'Paróquia São José Operário',
        document: '12.345.678/0001-90',
      },
    });
  }

  const event = await prisma.event.upsert({
    where: { slug: 'quermesse-sao-jose-2026' },
    update: {},
    create: {
      organizationId: org.id,
      name: 'Quermesse Beneficente São José 2026',
      slug: 'quermesse-sao-jose-2026',
      status: 'ACTIVE',
      onlineFeePercent: 400, // 4,00%
      physicalFeePercent: 300, // 3,00%
      allowRefunds: true,
      minRechargeCents: 500, // R$ 5,00
      residualDonationMessage:
        'Reembolso disponível no Caixa Central até o encerramento oficial da festa. Após o encerramento, eventuais saldos residuais serão integralmente convertidos em doação para as obras sociais da Paróquia São José Operário.',
    },
  });

  const adminHash = await bcrypt.hash('Admin@2026!', 10);
  const cashierHash = await bcrypt.hash('Caixa@2026!', 10);
  const stallHash = await bcrypt.hash('Barraca@2026!', 10);

  await prisma.user.upsert({
    where: { email: 'admin@paroquiasaojose.org.br' },
    update: { organizationId: org.id, eventId: event.id, active: true },
    create: {
      organizationId: org.id,
      eventId: event.id,
      name: 'Pe. Marcos (Tesouraria)',
      email: 'admin@paroquiasaojose.org.br',
      passwordHash: adminHash,
      role: 'EVENT_ADMIN',
      active: true,
    },
  });

  await prisma.user.upsert({
    where: { email: 'caixa@paroquiasaojose.org.br' },
    update: { organizationId: org.id, eventId: event.id, active: true },
    create: {
      organizationId: org.id,
      eventId: event.id,
      name: 'Maria (Caixa Central 01)',
      email: 'caixa@paroquiasaojose.org.br',
      passwordHash: cashierHash,
      role: 'CASHIER',
      active: true,
    },
  });

  const stallOperator = await prisma.user.upsert({
    where: { email: 'barraca@paroquiasaojose.org.br' },
    update: { organizationId: org.id, eventId: event.id, active: true },
    create: {
      organizationId: org.id,
      eventId: event.id,
      name: 'João (Operador de Barraca)',
      email: 'barraca@paroquiasaojose.org.br',
      passwordHash: stallHash,
      role: 'STALL_OPERATOR',
      active: true,
    },
  });

  // Barraca 1: Pastel & Salgados
  let stall1 = await prisma.stall.findFirst({
    where: { eventId: event.id, name: 'Pastel & Salgados' },
  });
  if (!stall1) {
    stall1 = await prisma.stall.create({
      data: {
        eventId: event.id,
        name: 'Pastel & Salgados',
        active: true,
        products: {
          create: [
            { name: 'Pastel de Carne', priceCents: 1200, color: 'amber', icon: '🥟', sortOrder: 1 },
            { name: 'Pastel de Queijo', priceCents: 1200, color: 'yellow', icon: '🧀', sortOrder: 2 },
            { name: 'Pastel de Pizza', priceCents: 1300, color: 'orange', icon: '🍕', sortOrder: 3 },
            { name: 'Coxinha Especial', priceCents: 1000, color: 'amber', icon: '🍗', sortOrder: 4 },
            { name: 'Caldo de Cana 400ml', priceCents: 800, color: 'emerald', icon: '🥤', sortOrder: 5 },
          ],
        },
      },
    });
  }

  // Barraca 2: Bebidas & Doces Juninos
  let stall2 = await prisma.stall.findFirst({
    where: { eventId: event.id, name: 'Bebidas & Doces' },
  });
  if (!stall2) {
    stall2 = await prisma.stall.create({
      data: {
        eventId: event.id,
        name: 'Bebidas & Doces',
        active: true,
        products: {
          create: [
            { name: 'Refrigerante Lata', priceCents: 700, color: 'red', icon: '🥫', sortOrder: 1 },
            { name: 'Água Mineral 500ml', priceCents: 400, color: 'sky', icon: '💧', sortOrder: 2 },
            { name: 'Quentão Tradicional', priceCents: 1000, color: 'rose', icon: '🍷', sortOrder: 3 },
            { name: 'Milho Verde no Prato', priceCents: 900, color: 'yellow', icon: '🌽', sortOrder: 4 },
            { name: 'Maçã do Amor', priceCents: 800, color: 'red', icon: '🍎', sortOrder: 5 },
          ],
        },
      },
    });
  }

  // Vincular operador às duas barracas
  for (const stall of [stall1, stall2]) {
    await prisma.stallOperator.upsert({
      where: {
        userId_stallId: {
          userId: stallOperator.id,
          stallId: stall.id,
        },
      },
      update: {},
      create: {
        userId: stallOperator.id,
        stallId: stall.id,
      },
    });
  }

  // 5 Cartões de Teste
  const frontendUrl = (process.env.FRONTEND_URL || 'http://localhost:3006').replace(/\/+$/, '');
  const demoShortCodes = ['KRM-1001', 'KRM-1002', 'KRM-1003', 'KRM-1004', 'KRM-1005'];

  for (const shortCode of demoShortCodes) {
    const card = await prisma.card.upsert({
      where: {
        eventId_shortCode: {
          eventId: event.id,
          shortCode,
        },
      },
      update: {},
      create: {
        eventId: event.id,
        shortCode,
        publicToken: generatePublicToken(),
        batchCode: 'DEMO-001',
        balanceCents: 0,
        status: 'ACTIVE',
      },
    });
    console.log(`[Seed] Cartão ${card.shortCode} -> ${frontendUrl}/c/${card.publicToken}`);
  }

  console.log('[Seed] Dados de demonstração prontos!');
}

main()
  .catch((err) => {
    console.error('[Seed] Erro fatal:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
