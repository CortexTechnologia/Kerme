'use strict';

const { AppError } = require('../lib/errors');

const REVERSAL_WINDOW_MS = 5 * 60 * 1000; // 5 minutos

function formatBRL(cents) {
  const value = Number(cents || 0) / 100;
  return value.toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });
}

/**
 * Calcula comissão em centavos a partir de basis points (ex: 400 = 4,00%).
 * Usa arredondamento simétrico para o centavo inteiro mais próximo.
 */
function calculateFeeCents(amountCents, feeBasisPoints) {
  if (!Number.isInteger(amountCents) || amountCents < 0) {
    throw new AppError('Valor monetário deve ser inteiro positivo em centavos.', 400, 'INVALID_AMOUNT');
  }
  if (!Number.isInteger(feeBasisPoints) || feeBasisPoints < 0 || feeBasisPoints > 10000) {
    throw new AppError('Taxa percentual (basis points) inválida.', 400, 'INVALID_FEE_PERCENT');
  }
  return Math.round((amountCents * feeBasisPoints) / 10000);
}

/**
 * Extrai o publicToken limpo caso o leitor QR envie a URL completa (ex: https://.../c/<token>)
 */
function extractPublicToken(rawInput) {
  if (!rawInput || typeof rawInput !== 'string') return '';
  const trimmed = rawInput.trim();
  const match = trimmed.match(/\/c\/([A-Za-z0-9_-]+)\/?(?:\?.*)?$/);
  if (match && match[1]) {
    return match[1];
  }
  return trimmed;
}

/**
 * Localiza cartão no evento via publicToken (URL/QR) ou shortCode (apenas para Caixa).
 */
async function resolveCardForCashier(db, eventId, rawIdentifier) {
  if (!rawIdentifier || typeof rawIdentifier !== 'string') {
    throw new AppError('Identificador do cartão é obrigatório.', 400, 'CARD_IDENTIFIER_REQUIRED');
  }
  const trimmed = rawIdentifier.trim();
  const maybeToken = extractPublicToken(trimmed);

  // 1) Tenta por publicToken
  const byToken = await db.card.findUnique({
    where: { publicToken: maybeToken },
  });
  if (byToken) {
    if (byToken.eventId !== eventId) {
      throw new AppError('Este cartão pertence a outro evento.', 404, 'CARD_WRONG_EVENT');
    }
    return byToken;
  }

  // 2) Tenta por shortCode normalizado em maiúsculas no evento
  const normalizedShort = trimmed.toUpperCase();
  const byShortCode = await db.card.findUnique({
    where: {
      eventId_shortCode: {
        eventId,
        shortCode: normalizedShort,
      },
    },
  });

  if (!byShortCode) {
    throw new AppError('Cartão não encontrado neste evento.', 404, 'CARD_NOT_FOUND');
  }

  return byShortCode;
}

/**
 * Verifica transação prévia pela chave de idempotência.
 */
async function findExistingTransactionByKey(prisma, idempotencyKey) {
  if (!idempotencyKey) return null;
  const existing = await prisma.transaction.findUnique({
    where: { idempotencyKey },
    include: {
      card: true,
      stall: true,
    },
  });
  return existing;
}

function isUniqueConstraintError(err) {
  return Boolean(err && err.code === 'P2002');
}

/**
 * Cobrança de venda na Barraca (POST /api/stall/charge).
 * Exige leitura do publicToken (nunca shortCode), transação atômica condicional e idempotência.
 */
async function chargeStallSale(
  prisma,
  { operatorId, userRole, userOrgId, userEventId, stallId, qrContent, items, idempotencyKey }
) {
  if (!idempotencyKey || typeof idempotencyKey !== 'string') {
    throw new AppError('idempotencyKey é obrigatório.', 400, 'IDEMPOTENCY_KEY_REQUIRED');
  }

  const publicToken = extractPublicToken(qrContent);
  if (!publicToken) {
    throw new AppError('QR Code do cartão inválido.', 400, 'INVALID_QR_CODE');
  }

  if (!Array.isArray(items) || items.length === 0) {
    throw new AppError('O carrinho de cobrança está vazio.', 400, 'EMPTY_CART');
  }

  const stall = await prisma.stall.findUnique({
    where: { id: stallId },
    include: {
      event: true,
      operators: {
        where: { userId: operatorId },
      },
      products: true,
    },
  });

  if (!stall) {
    throw new AppError('Barraca não encontrada.', 404, 'STALL_NOT_FOUND');
  }

  // Isolamento Multi-Tenant e vínculo do operador com a barraca (sempre ANTES da checagem de idempotência)
  if (userRole === 'STALL_OPERATOR') {
    if (stall.operators.length === 0) {
      throw new AppError(
        'Operador não possui permissão para cobrar nesta barraca.',
        403,
        'STALL_ACCESS_DENIED'
      );
    }
  } else if (userRole === 'EVENT_ADMIN') {
    if (
      stall.event.organizationId !== userOrgId ||
      (userEventId && stall.eventId !== userEventId)
    ) {
      throw new AppError('Acesso negado a barraca de outra organização ou evento.', 403, 'FORBIDDEN');
    }
  } else if (userRole !== 'SUPER_ADMIN') {
    throw new AppError('Perfil sem permissão para vendas de barraca.', 403, 'FORBIDDEN');
  }

  const existing = await findExistingTransactionByKey(prisma, idempotencyKey);
  if (existing) {
    if (existing.stallId !== stall.id || existing.eventId !== stall.eventId) {
      throw new AppError(
        'Chave de idempotência já utilizada em outra barraca ou evento.',
        409,
        'IDEMPOTENCY_KEY_CONFLICT'
      );
    }
    return {
      transaction: existing,
      card: existing.card,
      remainingBalanceCents: existing.balanceAfterCents,
      idempotent: true,
    };
  }

  if (!stall.active) {
    throw new AppError('Esta barraca está inativa.', 409, 'STALL_INACTIVE');
  }

  if (stall.event.status !== 'ACTIVE') {
    throw new AppError(
      stall.event.status === 'CLOSED'
        ? 'Evento encerrado. Novas vendas estão bloqueadas.'
        : 'Evento ainda não está ativo para vendas.',
      409,
      'EVENT_NOT_ACTIVE'
    );
  }

  // Consolida quantidades por produto e calcula total usando exclusivamente preços em centavos do banco
  const mergedQuantities = new Map();
  for (const item of items) {
    if (!item.productId || !Number.isInteger(item.quantity) || item.quantity <= 0) {
      throw new AppError('Item inválido no carrinho.', 400, 'INVALID_CART_ITEM');
    }
    mergedQuantities.set(
      item.productId,
      (mergedQuantities.get(item.productId) || 0) + item.quantity
    );
  }

  const productsById = new Map(stall.products.map((p) => [p.id, p]));
  const itemsSnapshot = [];
  let totalCents = 0;

  for (const [productId, quantity] of mergedQuantities.entries()) {
    const product = productsById.get(productId);
    if (!product || !product.active) {
      throw new AppError(
        'Um ou mais produtos selecionados não existem ou estão inativos nesta barraca.',
        400,
        'PRODUCT_UNAVAILABLE'
      );
    }
    const subtotalCents = product.priceCents * quantity;
    totalCents += subtotalCents;
    itemsSnapshot.push({
      productId: product.id,
      name: product.name,
      priceCents: product.priceCents,
      quantity,
      subtotalCents,
    });
  }

  if (totalCents <= 0) {
    throw new AppError('Valor total da venda deve ser maior que zero.', 400, 'INVALID_TOTAL');
  }

  try {
    const result = await prisma.$transaction(async (tx) => {
      const currentEvent = await tx.event.findUnique({
        where: { id: stall.eventId },
        select: { status: true },
      });
      if (!currentEvent || currentEvent.status !== 'ACTIVE') {
        throw new AppError('Evento encerrado ou inativo. Venda bloqueada.', 409, 'EVENT_NOT_ACTIVE');
      }

      const card = await tx.card.findUnique({
        where: { publicToken },
      });

      if (!card || card.eventId !== stall.eventId) {
        throw new AppError(
          'Cartão inválido ou pertencente a outro evento.',
          404,
          'CARD_INVALID'
        );
      }

      if (card.status !== 'ACTIVE') {
        const reason =
          card.status === 'BLOCKED'
            ? 'Cartão bloqueado por perda/segurança. Encaminhe o cliente ao Caixa Central.'
            : 'Cartão encerrado (saldo residual convertido em doação).';
        throw new AppError(reason, 409, 'CARD_NOT_ACTIVE', {
          cardStatus: card.status,
          shortCode: card.shortCode,
        });
      }

      // Atualização atômica condicional (impede saldo negativo e race conditions concorrentes)
      const updated = await tx.card.updateMany({
        where: {
          id: card.id,
          eventId: stall.eventId,
          status: 'ACTIVE',
          balanceCents: { gte: totalCents },
        },
        data: {
          balanceCents: { decrement: totalCents },
        },
      });

      if (updated.count !== 1) {
        const latestCard = await tx.card.findUnique({
          where: { id: card.id },
        });

        if (!latestCard || latestCard.status !== 'ACTIVE') {
          throw new AppError('Cartão bloqueado ou inativo.', 409, 'CARD_NOT_ACTIVE', {
            cardStatus: latestCard?.status || 'UNKNOWN',
          });
        }

        const currentBalanceCents = latestCard.balanceCents;
        const missingCents = Math.max(0, totalCents - currentBalanceCents);

        throw new AppError(
          `Saldo insuficiente — Saldo atual: ${formatBRL(currentBalanceCents)} | Faltam: ${formatBRL(missingCents)}`,
          422,
          'INSUFFICIENT_BALANCE',
          {
            currentBalanceCents,
            requiredCents: totalCents,
            missingCents,
            shortCode: latestCard.shortCode,
          }
        );
      }

      // Enquanto detém o row lock da atualização acima, lê o saldo exato pós-débito
      const freshCard = await tx.card.findUnique({
        where: { id: card.id },
      });

      const transaction = await tx.transaction.create({
        data: {
          eventId: stall.eventId,
          cardId: card.id,
          type: 'DEBIT_SALE',
          amountCents: totalCents,
          balanceAfterCents: freshCard.balanceCents,
          stallId: stall.id,
          operatorId,
          itemsJson: itemsSnapshot,
          idempotencyKey,
        },
      });

      return {
        transaction,
        card: freshCard,
        remainingBalanceCents: freshCard.balanceCents,
        idempotent: false,
      };
    });

    return result;
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      const concurrentExisting = await findExistingTransactionByKey(prisma, idempotencyKey);
      if (concurrentExisting) {
        return {
          transaction: concurrentExisting,
          card: concurrentExisting.card,
          remainingBalanceCents: concurrentExisting.balanceAfterCents,
          idempotent: true,
        };
      }
    }
    throw err;
  }
}

/**
 * Estorno de venda pela Barraca (permitido até 5 minutos após a venda -> CHARGE_REVERSAL).
 */
async function reverseStallSale(
  prisma,
  { operatorId, userRole, userOrgId, userEventId, transactionId, idempotencyKey, now = new Date() }
) {
  const effectiveKey = idempotencyKey || `charge-reversal:${transactionId}`;

  const saleTx = await prisma.transaction.findUnique({
    where: { id: transactionId },
    include: {
      event: true,
      stall: {
        include: {
          operators: {
            where: { userId: operatorId },
          },
        },
      },
    },
  });

  if (!saleTx || saleTx.type !== 'DEBIT_SALE') {
    throw new AppError('Venda original não encontrada para estorno.', 404, 'SALE_NOT_FOUND');
  }

  // Isolamento Multi-Tenant e vínculo ANTES da checagem de idempotência
  if (userRole === 'STALL_OPERATOR') {
    if (!saleTx.stall || saleTx.stall.operators.length === 0) {
      throw new AppError(
        'Operador não vinculado à barraca desta venda.',
        403,
        'STALL_ACCESS_DENIED'
      );
    }
  } else if (userRole === 'EVENT_ADMIN') {
    if (
      saleTx.event.organizationId !== userOrgId ||
      (userEventId && saleTx.eventId !== userEventId)
    ) {
      throw new AppError('Acesso negado a venda de outra organização ou evento.', 403, 'FORBIDDEN');
    }
  } else if (userRole !== 'SUPER_ADMIN') {
    throw new AppError('Sem permissão para estornar venda.', 403, 'FORBIDDEN');
  }

  const existing = await findExistingTransactionByKey(prisma, effectiveKey);
  if (existing) {
    if (existing.referenceTransactionId !== saleTx.id || existing.eventId !== saleTx.eventId) {
      throw new AppError(
        'Chave de idempotência já utilizada em outra operação.',
        409,
        'IDEMPOTENCY_KEY_CONFLICT'
      );
    }
    return {
      transaction: existing,
      card: existing.card,
      idempotent: true,
    };
  }

  if (saleTx.event.status !== 'ACTIVE') {
    throw new AppError('Evento encerrado. Não é possível estornar vendas.', 409, 'EVENT_CLOSED');
  }

  const elapsedMs = now.getTime() - new Date(saleTx.createdAt).getTime();
  if (elapsedMs > REVERSAL_WINDOW_MS) {
    throw new AppError(
      'Prazo máximo de 5 minutos para estorno na barraca expirado.',
      422,
      'REVERSAL_WINDOW_EXPIRED'
    );
  }

  try {
    return await prisma.$transaction(async (tx) => {
      const currentEvent = await tx.event.findUnique({
        where: { id: saleTx.eventId },
        select: { status: true },
      });
      if (!currentEvent || currentEvent.status !== 'ACTIVE') {
        throw new AppError('Evento encerrado. Não é possível estornar vendas.', 409, 'EVENT_CLOSED');
      }

      // Adquire row lock no cartão primeiro para serializar tentativas simultâneas de estorno
      const updated = await tx.card.updateMany({
        where: {
          id: saleTx.cardId,
          eventId: saleTx.eventId,
          status: 'ACTIVE',
        },
        data: {
          balanceCents: { increment: saleTx.amountCents },
        },
      });

      if (updated.count !== 1) {
        throw new AppError(
          'Não é possível estornar para um cartão bloqueado ou encerrado.',
          409,
          'CARD_NOT_ACTIVE'
        );
      }

      const alreadyReversed = await tx.transaction.findFirst({
        where: {
          referenceTransactionId: saleTx.id,
          type: 'CHARGE_REVERSAL',
        },
      });

      if (alreadyReversed) {
        throw new AppError('Esta venda já foi estornada anteriormente.', 409, 'ALREADY_REVERSED');
      }

      const freshCard = await tx.card.findUnique({
        where: { id: saleTx.cardId },
      });

      const reversalTx = await tx.transaction.create({
        data: {
          eventId: saleTx.eventId,
          cardId: saleTx.cardId,
          type: 'CHARGE_REVERSAL',
          amountCents: saleTx.amountCents,
          balanceAfterCents: freshCard.balanceCents,
          stallId: saleTx.stallId,
          operatorId,
          referenceTransactionId: saleTx.id,
          itemsJson: saleTx.itemsJson,
          idempotencyKey: effectiveKey,
        },
      });

      return {
        transaction: reversalTx,
        card: freshCard,
        idempotent: false,
      };
    });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      const concurrentExisting = await findExistingTransactionByKey(prisma, effectiveKey);
      if (concurrentExisting) {
        return {
          transaction: concurrentExisting,
          card: concurrentExisting.card,
          idempotent: true,
        };
      }
    }
    throw err;
  }
}

const PAYMENT_METHOD_TO_TX_TYPE = {
  CASH: 'CREDIT_CASH',
  POS_DEBIT: 'CREDIT_POS_DEBIT',
  POS_CREDIT: 'CREDIT_POS_CREDIT',
};

/**
 * Recarga presencial no Caixa Físico (Dinheiro / Maquininha Débito / Maquininha Crédito).
 */
async function rechargePhysicalCard(
  prisma,
  { operatorId, cashierSessionId, cardIdentifier, amountCents, method, holderName, idempotencyKey }
) {
  if (!idempotencyKey || typeof idempotencyKey !== 'string') {
    throw new AppError('idempotencyKey é obrigatório.', 400, 'IDEMPOTENCY_KEY_REQUIRED');
  }

  const txType = PAYMENT_METHOD_TO_TX_TYPE[method];
  if (!txType) {
    throw new AppError('Meio de pagamento inválido.', 400, 'INVALID_PAYMENT_METHOD');
  }

  if (!Number.isInteger(amountCents) || amountCents < 100) {
    throw new AppError(
      'Valor da recarga presencial deve ser de no mínimo R$ 1,00 (100 centavos).',
      400,
      'INVALID_RECHARGE_AMOUNT'
    );
  }

  const session = await prisma.cashierSession.findUnique({
    where: { id: cashierSessionId },
    include: { event: true },
  });

  if (!session || session.status !== 'OPEN') {
    throw new AppError('Turno de caixa não encontrado ou já fechado.', 409, 'CASHIER_SESSION_CLOSED');
  }

  if (session.operatorId !== operatorId) {
    throw new AppError('Este turno de caixa pertence a outro operador.', 403, 'FORBIDDEN');
  }

  const existing = await findExistingTransactionByKey(prisma, idempotencyKey);
  if (existing) {
    if (existing.cashierSessionId !== session.id || existing.eventId !== session.eventId) {
      throw new AppError(
        'Chave de idempotência já utilizada em outro turno ou evento.',
        409,
        'IDEMPOTENCY_KEY_CONFLICT'
      );
    }
    return {
      transaction: existing,
      card: existing.card,
      idempotent: true,
    };
  }

  if (session.event.status !== 'ACTIVE') {
    throw new AppError('Evento não está ativo para recargas.', 409, 'EVENT_NOT_ACTIVE');
  }

  const card = await resolveCardForCashier(prisma, session.eventId, cardIdentifier);
  const cleanHolderName =
    typeof holderName === 'string' && holderName.trim().length > 0
      ? holderName.trim()
      : undefined;

  try {
    return await prisma.$transaction(async (tx) => {
      const currentEvent = await tx.event.findUnique({
        where: { id: session.eventId },
        select: { status: true },
      });
      if (!currentEvent || currentEvent.status !== 'ACTIVE') {
        throw new AppError('Evento não está ativo para recargas.', 409, 'EVENT_NOT_ACTIVE');
      }

      const updated = await tx.card.updateMany({
        where: {
          id: card.id,
          eventId: session.eventId,
          status: 'ACTIVE',
        },
        data: {
          balanceCents: { increment: amountCents },
          ...(cleanHolderName ? { holderName: cleanHolderName } : {}),
        },
      });

      if (updated.count !== 1) {
        throw new AppError(
          'Não é possível recarregar um cartão bloqueado ou encerrado.',
          409,
          'CARD_NOT_ACTIVE'
        );
      }

      const freshCard = await tx.card.findUnique({
        where: { id: card.id },
      });

      const transaction = await tx.transaction.create({
        data: {
          eventId: session.eventId,
          cardId: card.id,
          type: txType,
          amountCents,
          balanceAfterCents: freshCard.balanceCents,
          operatorId,
          cashierSessionId: session.id,
          idempotencyKey,
        },
      });

      return {
        transaction,
        card: freshCard,
        idempotent: false,
      };
    });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      const concurrentExisting = await findExistingTransactionByKey(prisma, idempotencyKey);
      if (concurrentExisting) {
        return {
          transaction: concurrentExisting,
          card: concurrentExisting.card,
          idempotent: true,
        };
      }
    }
    throw err;
  }
}

/**
 * Reembolso / Saque de saldo no Caixa Físico (REFUND_CASH).
 */
async function refundPhysicalCard(
  prisma,
  { operatorId, cashierSessionId, cardIdentifier, amountCents, idempotencyKey }
) {
  if (!idempotencyKey || typeof idempotencyKey !== 'string') {
    throw new AppError('idempotencyKey é obrigatório.', 400, 'IDEMPOTENCY_KEY_REQUIRED');
  }

  const session = await prisma.cashierSession.findUnique({
    where: { id: cashierSessionId },
    include: { event: true },
  });

  if (!session || session.status !== 'OPEN') {
    throw new AppError('Turno de caixa não está aberto.', 409, 'CASHIER_SESSION_CLOSED');
  }

  if (session.operatorId !== operatorId) {
    throw new AppError('Este turno de caixa pertence a outro operador.', 403, 'FORBIDDEN');
  }

  const existing = await findExistingTransactionByKey(prisma, idempotencyKey);
  if (existing) {
    if (existing.cashierSessionId !== session.id || existing.eventId !== session.eventId) {
      throw new AppError(
        'Chave de idempotência já utilizada em outro turno ou evento.',
        409,
        'IDEMPOTENCY_KEY_CONFLICT'
      );
    }
    return {
      transaction: existing,
      card: existing.card,
      idempotent: true,
    };
  }

  if (session.event.status !== 'ACTIVE') {
    throw new AppError('Evento não está ativo.', 409, 'EVENT_NOT_ACTIVE');
  }

  if (!session.event.allowRefunds) {
    throw new AppError(
      'As regras deste evento não permitem reembolso de saldo.',
      403,
      'REFUNDS_NOT_ALLOWED'
    );
  }

  const card = await resolveCardForCashier(prisma, session.eventId, cardIdentifier);
  if (card.status !== 'ACTIVE') {
    throw new AppError('Cartão bloqueado ou encerrado.', 409, 'CARD_NOT_ACTIVE');
  }

  const refundAmount = amountCents !== undefined && amountCents !== null ? amountCents : card.balanceCents;

  if (!Number.isInteger(refundAmount) || refundAmount <= 0) {
    throw new AppError('Cartão não possui saldo disponível para reembolso.', 422, 'ZERO_BALANCE');
  }

  try {
    return await prisma.$transaction(async (tx) => {
      const updated = await tx.card.updateMany({
        where: {
          id: card.id,
          eventId: session.eventId,
          status: 'ACTIVE',
          balanceCents: { gte: refundAmount },
        },
        data: {
          balanceCents: { decrement: refundAmount },
        },
      });

      if (updated.count !== 1) {
        const latestCard = await tx.card.findUnique({ where: { id: card.id } });
        throw new AppError(
          `Saldo insuficiente para reembolso. Saldo atual: ${formatBRL(latestCard?.balanceCents || 0)}`,
          422,
          'INSUFFICIENT_BALANCE',
          {
            currentBalanceCents: latestCard?.balanceCents || 0,
            requiredCents: refundAmount,
          }
        );
      }

      const freshCard = await tx.card.findUnique({ where: { id: card.id } });

      const transaction = await tx.transaction.create({
        data: {
          eventId: session.eventId,
          cardId: card.id,
          type: 'REFUND_CASH',
          amountCents: refundAmount,
          balanceAfterCents: freshCard.balanceCents,
          operatorId,
          cashierSessionId: session.id,
          idempotencyKey,
        },
      });

      return {
        transaction,
        card: freshCard,
        idempotent: false,
      };
    });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      const concurrentExisting = await findExistingTransactionByKey(prisma, idempotencyKey);
      if (concurrentExisting) {
        return {
          transaction: concurrentExisting,
          card: concurrentExisting.card,
          idempotent: true,
        };
      }
    }
    throw err;
  }
}

/**
 * Gestão de Cartão Perdido: bloqueia cartão antigo (BLOCKED) e transfere saldo
 * atomicamente para um novo cartão ativo (TRANSFER_OUT / TRANSFER_IN).
 */
async function transferLostCard(
  prisma,
  { operatorId, cashierSessionId, sourceCardIdentifier, targetCardIdentifier, idempotencyKey }
) {
  if (!idempotencyKey || typeof idempotencyKey !== 'string') {
    throw new AppError('idempotencyKey é obrigatório.', 400, 'IDEMPOTENCY_KEY_REQUIRED');
  }

  const outKey = `${idempotencyKey}:out`;
  const inKey = `${idempotencyKey}:in`;

  const session = await prisma.cashierSession.findUnique({
    where: { id: cashierSessionId },
    include: { event: true },
  });

  if (!session || session.status !== 'OPEN') {
    throw new AppError('Abra um turno de caixa antes de transferir cartões.', 409, 'CASHIER_SESSION_CLOSED');
  }

  if (session.operatorId !== operatorId) {
    throw new AppError('Este turno de caixa pertence a outro operador.', 403, 'FORBIDDEN');
  }

  const existingOut = await findExistingTransactionByKey(prisma, outKey);
  if (existingOut) {
    if (existingOut.cashierSessionId !== session.id || existingOut.eventId !== session.eventId) {
      throw new AppError(
        'Chave de idempotência já utilizada em outro turno ou evento.',
        409,
        'IDEMPOTENCY_KEY_CONFLICT'
      );
    }
    const existingIn = await findExistingTransactionByKey(prisma, inKey);
    return {
      sourceCard: existingOut.card,
      targetCard: existingIn?.card || null,
      transferredCents: existingOut.amountCents,
      txOut: existingOut,
      txIn: existingIn,
      idempotent: true,
    };
  }

  if (session.event.status !== 'ACTIVE') {
    throw new AppError('Evento não está ativo.', 409, 'EVENT_NOT_ACTIVE');
  }

  const sourceCard = await resolveCardForCashier(prisma, session.eventId, sourceCardIdentifier);
  const targetCard = await resolveCardForCashier(prisma, session.eventId, targetCardIdentifier);

  if (sourceCard.id === targetCard.id) {
    throw new AppError(
      'O cartão de destino deve ser diferente do cartão bloqueado.',
      400,
      'SAME_CARD_TRANSFER'
    );
  }

  if (sourceCard.status !== 'ACTIVE') {
    throw new AppError('O cartão de origem já está bloqueado ou encerrado.', 409, 'SOURCE_CARD_NOT_ACTIVE');
  }

  if (targetCard.status !== 'ACTIVE') {
    throw new AppError('O novo cartão de destino não está ativo.', 409, 'TARGET_CARD_NOT_ACTIVE');
  }

  if (targetCard.balanceCents !== 0) {
    throw new AppError(
      'Por segurança, o novo cartão de destino deve estar virgem (saldo R$ 0,00).',
      409,
      'TARGET_CARD_NOT_EMPTY'
    );
  }

  return prisma.$transaction(async (tx) => {
    const currentSource = await tx.card.findUnique({ where: { id: sourceCard.id } });
    if (!currentSource || currentSource.status !== 'ACTIVE') {
      throw new AppError('Cartão de origem não está mais ativo.', 409, 'SOURCE_CARD_NOT_ACTIVE');
    }

    const transferAmount = currentSource.balanceCents;

    // Bloqueia e zera o cartão antigo com guarda condicional exata do saldo lido
    const blocked = await tx.card.updateMany({
      where: {
        id: currentSource.id,
        eventId: session.eventId,
        status: 'ACTIVE',
        balanceCents: transferAmount,
      },
      data: {
        status: 'BLOCKED',
        balanceCents: 0,
      },
    });

    if (blocked.count !== 1) {
      throw new AppError(
        'O saldo do cartão de origem mudou durante a operação. Tente novamente.',
        409,
        'CONCURRENT_CARD_MODIFICATION'
      );
    }

    // Credita o novo cartão (garantindo que continua virgem e ativo)
    const credited = await tx.card.updateMany({
      where: {
        id: targetCard.id,
        eventId: session.eventId,
        status: 'ACTIVE',
        balanceCents: 0,
      },
      data: {
        balanceCents: { increment: transferAmount },
        ...(currentSource.holderName ? { holderName: currentSource.holderName } : {}),
      },
    });

    if (credited.count !== 1) {
      throw new AppError(
        'O cartão de destino não está disponível ou já possui saldo.',
        409,
        'TARGET_CARD_UNAVAILABLE'
      );
    }

    const freshSource = await tx.card.findUnique({ where: { id: currentSource.id } });
    const freshTarget = await tx.card.findUnique({ where: { id: targetCard.id } });

    let txOut = null;
    let txIn = null;

    if (transferAmount > 0) {
      txOut = await tx.transaction.create({
        data: {
          eventId: session.eventId,
          cardId: freshSource.id,
          type: 'TRANSFER_OUT',
          amountCents: transferAmount,
          balanceAfterCents: 0,
          operatorId,
          cashierSessionId: session.id,
          idempotencyKey: outKey,
        },
      });

      txIn = await tx.transaction.create({
        data: {
          eventId: session.eventId,
          cardId: freshTarget.id,
          type: 'TRANSFER_IN',
          amountCents: transferAmount,
          balanceAfterCents: freshTarget.balanceCents,
          operatorId,
          cashierSessionId: session.id,
          referenceTransactionId: txOut.id,
          idempotencyKey: inKey,
        },
      });
    }

    return {
      sourceCard: freshSource,
      targetCard: freshTarget,
      transferredCents: transferAmount,
      txOut,
      txIn,
      idempotent: false,
    };
  });
}

/**
 * Calcula o resumo financeiro de um Turno de Caixa (aberto ou fechado).
 */
async function getCashierSessionSummary(prisma, sessionId) {
  const session = await prisma.cashierSession.findUnique({
    where: { id: sessionId },
    include: {
      operator: {
        select: { id: true, name: true, email: true },
      },
      event: {
        select: { id: true, name: true, allowRefunds: true, status: true },
      },
      transactions: true,
    },
  });

  if (!session) {
    throw new AppError('Turno de caixa não encontrado.', 404, 'CASHIER_SESSION_NOT_FOUND');
  }

  let cashRechargesCents = 0;
  let posDebitCents = 0;
  let posCreditCents = 0;
  let cashRefundsCents = 0;
  let txCount = 0;

  for (const t of session.transactions) {
    txCount += 1;
    if (t.type === 'CREDIT_CASH') cashRechargesCents += t.amountCents;
    else if (t.type === 'CREDIT_POS_DEBIT') posDebitCents += t.amountCents;
    else if (t.type === 'CREDIT_POS_CREDIT') posCreditCents += t.amountCents;
    else if (t.type === 'REFUND_CASH') cashRefundsCents += t.amountCents;
  }

  const expectedCashInDrawerCents =
    session.openingFloatCents + cashRechargesCents - cashRefundsCents;
  const expectedPosTotalCents = posDebitCents + posCreditCents;
  const differenceCents =
    session.countedCashCents !== null && session.countedCashCents !== undefined
      ? session.countedCashCents - expectedCashInDrawerCents
      : null;

  return {
    session: {
      id: session.id,
      eventId: session.eventId,
      operatorId: session.operatorId,
      operator: session.operator,
      event: session.event,
      status: session.status,
      openingFloatCents: session.openingFloatCents,
      expectedCashCents:
        session.expectedCashCents !== null ? session.expectedCashCents : expectedCashInDrawerCents,
      expectedPosDebitCents:
        session.expectedPosDebitCents !== null ? session.expectedPosDebitCents : posDebitCents,
      expectedPosCreditCents:
        session.expectedPosCreditCents !== null ? session.expectedPosCreditCents : posCreditCents,
      countedCashCents: session.countedCashCents,
      notes: session.notes,
      openedAt: session.openedAt,
      closedAt: session.closedAt,
    },
    metrics: {
      openingFloatCents: session.openingFloatCents,
      cashRechargesCents,
      cashRefundsCents,
      expectedCashInDrawerCents,
      posDebitCents,
      posCreditCents,
      expectedPosTotalCents,
      countedCashCents: session.countedCashCents,
      differenceCents,
      transactionsCount: txCount,
    },
  };
}

/**
 * Fecha o Turno de Caixa registrando conferência física e eventual quebra/sobra.
 */
async function closeCashierSession(
  prisma,
  { sessionId, operatorId, countedCashCents, notes }
) {
  if (!Number.isInteger(countedCashCents) || countedCashCents < 0) {
    throw new AppError('Valor conferido em dinheiro inválido.', 400, 'INVALID_COUNTED_CASH');
  }

  const summary = await getCashierSessionSummary(prisma, sessionId);
  if (summary.session.operatorId !== operatorId) {
    throw new AppError('Este turno pertence a outro operador.', 403, 'FORBIDDEN');
  }
  if (summary.session.status !== 'OPEN') {
    throw new AppError('Este turno de caixa já está fechado.', 409, 'SESSION_ALREADY_CLOSED');
  }

  const closedAt = new Date();
  const updated = await prisma.cashierSession.updateMany({
    where: {
      id: sessionId,
      status: 'OPEN',
    },
    data: {
      status: 'CLOSED',
      expectedCashCents: summary.metrics.expectedCashInDrawerCents,
      expectedPosDebitCents: summary.metrics.posDebitCents,
      expectedPosCreditCents: summary.metrics.posCreditCents,
      countedCashCents,
      notes: notes ? String(notes).trim() : null,
      closedAt,
    },
  });

  if (updated.count !== 1) {
    throw new AppError('Turno de caixa já foi encerrado.', 409, 'SESSION_ALREADY_CLOSED');
  }

  return getCashierSessionSummary(prisma, sessionId);
}

/**
 * Encerra o evento, bloqueia novas recargas/vendas e converte todos os saldos
 * residuais de cartões ativos em transação RESIDUAL_DONATION de forma atômica.
 */
async function closeEventAndConvertResiduals(prisma, { eventId, operatorId }) {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
  });

  if (!event) {
    throw new AppError('Evento não encontrado.', 404, 'EVENT_NOT_FOUND');
  }

  if (event.status === 'CLOSED') {
    throw new AppError('Este evento já foi encerrado anteriormente.', 409, 'EVENT_ALREADY_CLOSED');
  }

  const closedAt = new Date();

  const closureSummary = await prisma.$transaction(async (tx) => {
    const lockedEvent = await tx.event.updateMany({
      where: {
        id: eventId,
        status: { not: 'CLOSED' },
      },
      data: {
        status: 'CLOSED',
        closedAt,
      },
    });

    if (lockedEvent.count !== 1) {
      throw new AppError('Evento já foi encerrado.', 409, 'EVENT_ALREADY_CLOSED');
    }

    // Expira quaisquer intenções de pagamento Pix pendentes
    await tx.paymentIntent.updateMany({
      where: {
        eventId,
        status: 'PENDING',
      },
      data: {
        status: 'EXPIRED',
      },
    });

    const cardsWithBalance = await tx.card.findMany({
      where: {
        eventId,
        status: 'ACTIVE',
        balanceCents: { gt: 0 },
      },
    });

    let totalDonatedCents = 0;
    let donatedCardsCount = 0;

    for (const card of cardsWithBalance) {
      const amount = card.balanceCents;
      const zeroed = await tx.card.updateMany({
        where: {
          id: card.id,
          eventId,
          status: 'ACTIVE',
          balanceCents: amount,
        },
        data: {
          balanceCents: 0,
          status: 'DONATED',
        },
      });

      if (zeroed.count !== 1) {
        throw new AppError(
          `Conflito concorrente ao converter saldo residual do cartão ${card.shortCode}. Tente novamente.`,
          409,
          'CONCURRENT_BALANCE_MODIFICATION'
        );
      }

      await tx.transaction.create({
        data: {
          eventId,
          cardId: card.id,
          type: 'RESIDUAL_DONATION',
          amountCents: amount,
          balanceAfterCents: 0,
          operatorId: operatorId || null,
          idempotencyKey: `residual-donation:${eventId}:${card.id}`,
        },
      });

      totalDonatedCents += amount;
      donatedCardsCount += 1;
    }

    return {
      closedAt,
      donatedCardsCount,
      totalDonatedCents,
    };
  });

  const report = await getEventFinancialReport(prisma, eventId);

  return {
    closure: closureSummary,
    report,
  };
}

/**
 * Relatório Financeiro Completo & Dashboard em Tempo Real de um Evento.
 */
async function getEventFinancialReport(prisma, eventId) {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    include: {
      organization: {
        select: {
          id: true,
          name: true,
          document: true,
          wooviSubaccountId: true,
          wooviPixKey: true,
          asaasWalletId: true,
          mpUserId: true,
        },
      },
      stalls: {
        include: {
          products: true,
        },
        orderBy: { name: 'asc' },
      },
      cashierSessions: {
        include: {
          operator: {
            select: { id: true, name: true, email: true },
          },
        },
        orderBy: { openedAt: 'desc' },
      },
    },
  });

  if (!event) {
    throw new AppError('Evento não encontrado.', 404, 'EVENT_NOT_FOUND');
  }

  const [transactions, cards, approvedPaymentIntents] = await Promise.all([
    prisma.transaction.findMany({
      where: { eventId },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.card.findMany({
      where: { eventId },
      select: {
        id: true,
        status: true,
        balanceCents: true,
      },
    }),
    prisma.paymentIntent.findMany({
      where: {
        eventId,
        status: 'APPROVED',
      },
      select: {
        id: true,
        amountCents: true,
        creditAmountCents: true,
        convenienceFeeCents: true,
        cortexFeeCents: true,
        applicationFeeCents: true,
      },
    }),
  ]);

  let pixOnlineCents = 0;
  let pixOnlineCount = 0;
  let onlineCardCents = 0;
  let onlineCardCount = 0;
  let cashCents = 0;
  let cashCount = 0;
  let posDebitCents = 0;
  let posDebitCount = 0;
  let posCreditCents = 0;
  let posCreditCount = 0;

  let grossSalesCents = 0;
  let grossSalesCount = 0;
  let reversalsCents = 0;
  let reversalsCount = 0;

  let refundsPaidCents = 0;
  let refundsPaidCount = 0;
  let residualDonationsCents = 0;
  let residualDonationsCount = 0;

  const stallStatsMap = new Map();
  for (const stall of event.stalls) {
    stallStatsMap.set(stall.id, {
      stallId: stall.id,
      stallName: stall.name,
      active: stall.active,
      grossSalesCents: 0,
      reversalsCents: 0,
      netSalesCents: 0,
      salesCount: 0,
    });
  }

  const productStatsMap = new Map();

  for (const tx of transactions) {
    switch (tx.type) {
      case 'CREDIT_PIX':
        pixOnlineCents += tx.amountCents;
        pixOnlineCount += 1;
        break;
      case 'CREDIT_ONLINE_CARD':
        onlineCardCents += tx.amountCents;
        onlineCardCount += 1;
        break;
      case 'CREDIT_CASH':
        cashCents += tx.amountCents;
        cashCount += 1;
        break;
      case 'CREDIT_POS_DEBIT':
        posDebitCents += tx.amountCents;
        posDebitCount += 1;
        break;
      case 'CREDIT_POS_CREDIT':
        posCreditCents += tx.amountCents;
        posCreditCount += 1;
        break;
      case 'DEBIT_SALE': {
        grossSalesCents += tx.amountCents;
        grossSalesCount += 1;
        if (tx.stallId) {
          const s = stallStatsMap.get(tx.stallId) || {
            stallId: tx.stallId,
            stallName: 'Barraca Removida',
            active: false,
            grossSalesCents: 0,
            reversalsCents: 0,
            netSalesCents: 0,
            salesCount: 0,
          };
          s.grossSalesCents += tx.amountCents;
          s.netSalesCents += tx.amountCents;
          s.salesCount += 1;
          stallStatsMap.set(tx.stallId, s);
        }
        if (Array.isArray(tx.itemsJson)) {
          for (const item of tx.itemsJson) {
            const key = item.productId || item.name;
            const p = productStatsMap.get(key) || {
              productId: item.productId || null,
              productName: item.name,
              stallId: tx.stallId || null,
              stallName: tx.stallId ? stallStatsMap.get(tx.stallId)?.stallName || '' : '',
              quantitySold: 0,
              netRevenueCents: 0,
            };
            p.quantitySold += Number(item.quantity || 0);
            p.netRevenueCents += Number(item.subtotalCents || 0);
            productStatsMap.set(key, p);
          }
        }
        break;
      }
      case 'CHARGE_REVERSAL': {
        reversalsCents += tx.amountCents;
        reversalsCount += 1;
        if (tx.stallId && stallStatsMap.has(tx.stallId)) {
          const s = stallStatsMap.get(tx.stallId);
          s.reversalsCents += tx.amountCents;
          s.netSalesCents -= tx.amountCents;
          s.salesCount = Math.max(0, s.salesCount - 1);
        }
        if (Array.isArray(tx.itemsJson)) {
          for (const item of tx.itemsJson) {
            const key = item.productId || item.name;
            if (productStatsMap.has(key)) {
              const p = productStatsMap.get(key);
              p.quantitySold = Math.max(0, p.quantitySold - Number(item.quantity || 0));
              p.netRevenueCents = Math.max(0, p.netRevenueCents - Number(item.subtotalCents || 0));
            }
          }
        }
        break;
      }
      case 'REFUND_CASH':
        refundsPaidCents += tx.amountCents;
        refundsPaidCount += 1;
        break;
      case 'RESIDUAL_DONATION':
        residualDonationsCents += tx.amountCents;
        residualDonationsCount += 1;
        break;
      default:
        break;
    }
  }

  const totalOnlineRechargedCents = pixOnlineCents + onlineCardCents;
  const totalPhysicalRechargedCents = cashCents + posDebitCents + posCreditCents;
  const totalRechargedCents = totalOnlineRechargedCents + totalPhysicalRechargedCents;
  const netConsumedCents = grossSalesCents - reversalsCents;

  let circulatingBalanceCents = 0;
  let activeCardsCount = 0;
  let blockedCardsCount = 0;
  let donatedCardsCount = 0;

  for (const c of cards) {
    circulatingBalanceCents += c.balanceCents;
    if (c.status === 'ACTIVE') activeCardsCount += 1;
    else if (c.status === 'BLOCKED') blockedCardsCount += 1;
    else if (c.status === 'DONATED') donatedCardsCount += 1;
  }

  // Soma do Split exato registrado nos PaymentIntents aprovados (cortexFeeCents)
  const intentsFeeSum = approvedPaymentIntents.reduce(
    (acc, pi) => acc + (pi.cortexFeeCents || pi.applicationFeeCents || 0),
    0
  );
  const onlineSplitFeeCents =
    approvedPaymentIntents.length > 0
      ? intentsFeeSum
      : calculateFeeCents(totalOnlineRechargedCents, event.onlineFeePercent);

  const physicalFeeToInvoiceCents = calculateFeeCents(
    totalPhysicalRechargedCents,
    event.physicalFeePercent
  );
  const totalCortexFeeCents = onlineSplitFeeCents + physicalFeeToInvoiceCents;

  const stallRanking = Array.from(stallStatsMap.values()).sort(
    (a, b) => b.netSalesCents - a.netSalesCents
  );
  const productRanking = Array.from(productStatsMap.values())
    .filter((p) => p.quantitySold > 0 || p.netRevenueCents > 0)
    .sort((a, b) => b.netRevenueCents - a.netRevenueCents);

  const ledgerExpectedCirculatingCents =
    totalRechargedCents - netConsumedCents - refundsPaidCents - residualDonationsCents;

  return {
    event: {
      id: event.id,
      name: event.name,
      slug: event.slug,
      status: event.status,
      onlineFeePercent: event.onlineFeePercent,
      physicalFeePercent: event.physicalFeePercent,
      allowRefunds: event.allowRefunds,
      minRechargeCents: event.minRechargeCents,
      residualDonationMessage: event.residualDonationMessage,
      closedAt: event.closedAt,
      createdAt: event.createdAt,
      organization: {
        id: event.organization.id,
        name: event.organization.name,
        document: event.organization.document,
        wooviActive: Boolean(event.organization.wooviSubaccountId || event.organization.wooviPixKey),
        asaasActive: Boolean(event.organization.asaasWalletId),
        mpConnected: Boolean(
          event.organization.wooviSubaccountId ||
            event.organization.wooviPixKey ||
            event.organization.asaasWalletId ||
            event.organization.mpUserId
        ),
      },
    },
    recharges: {
      pixOnlineCents,
      pixOnlineCount,
      onlineCardCents,
      onlineCardCount,
      totalOnlineRechargedCents,
      cashCents,
      cashCount,
      posDebitCents,
      posDebitCount,
      posCreditCents,
      posCreditCount,
      totalPhysicalRechargedCents,
      totalRechargedCents,
    },
    consumption: {
      grossSalesCents,
      grossSalesCount,
      reversalsCents,
      reversalsCount,
      netConsumedCents,
    },
    adjustments: {
      refundsPaidCents,
      refundsPaidCount,
      residualDonationsCents,
      residualDonationsCount,
    },
    cards: {
      totalCards: cards.length,
      activeCardsCount,
      blockedCardsCount,
      donatedCardsCount,
      circulatingBalanceCents,
      ledgerExpectedCirculatingCents,
      isLedgerBalanced: circulatingBalanceCents === ledgerExpectedCirculatingCents,
    },
    fees: {
      onlineFeePercent: event.onlineFeePercent,
      physicalFeePercent: event.physicalFeePercent,
      onlineSplitFeeCents,
      physicalFeeToInvoiceCents,
      totalCortexFeeCents,
      netInstitutionRevenueCents:
        totalRechargedCents - refundsPaidCents - totalCortexFeeCents,
    },
    stallRanking,
    productRanking,
    cashierSessions: event.cashierSessions.map((s) => ({
      id: s.id,
      operatorName: s.operator.name,
      operatorEmail: s.operator.email,
      status: s.status,
      openingFloatCents: s.openingFloatCents,
      expectedCashCents: s.expectedCashCents,
      expectedPosDebitCents: s.expectedPosDebitCents,
      expectedPosCreditCents: s.expectedPosCreditCents,
      countedCashCents: s.countedCashCents,
      differenceCents:
        s.countedCashCents !== null && s.expectedCashCents !== null
          ? s.countedCashCents - s.expectedCashCents
          : null,
      notes: s.notes,
      openedAt: s.openedAt,
      closedAt: s.closedAt,
    })),
  };
}

/**
 * Sanitiza células CSV contra CSV Formula Injection (=, +, -, @, TAB, CR) e escapa aspas duplas.
 */
function sanitizeCsvCell(val) {
  const raw = String(val ?? '');
  const normalized = raw.replace(/\r?\n/g, ' ');
  const neutralized = /^[\t\r ]*[=+\-@]/.test(normalized) || /^[\t\r]/.test(normalized)
    ? `'${normalized}`
    : normalized;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

/**
 * Gera CSV UTF-8 (com BOM para Excel/LibreOffice) do Relatório Final de Prestação de Contas.
 */
function generateFinancialReportCsv(report) {
  const lines = [];
  const esc = sanitizeCsvCell;
  const brl = (cents) => (Number(cents || 0) / 100).toFixed(2).replace('.', ',');

  lines.push(['RELATÓRIO DE PRESTAÇÃO DE CONTAS — CORTEXKERME'].map(esc).join(';'));
  lines.push(['Organização', report.event.organization.name].map(esc).join(';'));
  lines.push(['CNPJ/CPF', report.event.organization.document].map(esc).join(';'));
  lines.push(['Evento', report.event.name].map(esc).join(';'));
  lines.push(['Status', report.event.status].map(esc).join(';'));
  lines.push(
    [
      'Encerrado em',
      report.event.closedAt ? new Date(report.event.closedAt).toISOString() : 'Em andamento',
    ]
      .map(esc)
      .join(';')
  );
  lines.push('');

  lines.push(['1. RESUMO DE RECARGAS', 'QTD', 'VALOR (R$)'].map(esc).join(';'));
  lines.push(['Pix Online (Mercado Pago)', report.recharges.pixOnlineCount, brl(report.recharges.pixOnlineCents)].map(esc).join(';'));
  lines.push(['Caixa Físico — Dinheiro', report.recharges.cashCount, brl(report.recharges.cashCents)].map(esc).join(';'));
  lines.push(['Caixa Físico — Maquininha Débito', report.recharges.posDebitCount, brl(report.recharges.posDebitCents)].map(esc).join(';'));
  lines.push(['Caixa Físico — Maquininha Crédito', report.recharges.posCreditCount, brl(report.recharges.posCreditCents)].map(esc).join(';'));
  lines.push(['TOTAL RECARREGADO', '', brl(report.recharges.totalRechargedCents)].map(esc).join(';'));
  lines.push('');

  lines.push(['2. CONSUMO POR BARRACA', 'VENDAS LÍQUIDAS', 'BRUTO (R$)', 'ESTORNOS (R$)', 'LÍQUIDO (R$)'].map(esc).join(';'));
  for (const s of report.stallRanking) {
    lines.push([s.stallName, s.salesCount, brl(s.grossSalesCents), brl(s.reversalsCents), brl(s.netSalesCents)].map(esc).join(';'));
  }
  lines.push(['TOTAL CONSUMIDO NAS BARRACAS', '', brl(report.consumption.grossSalesCents), brl(report.consumption.reversalsCents), brl(report.consumption.netConsumedCents)].map(esc).join(';'));
  lines.push('');

  lines.push(['3. REEMBOLSOS, DOAÇÕES RESIDUAIS E SALDO CIRCULANTE', 'QTD', 'VALOR (R$)'].map(esc).join(';'));
  lines.push(['Reembolsos Pagos no Caixa', report.adjustments.refundsPaidCount, brl(report.adjustments.refundsPaidCents)].map(esc).join(';'));
  lines.push(['Saldos Residuais Convertidos em Doação', report.adjustments.residualDonationsCount, brl(report.adjustments.residualDonationsCents)].map(esc).join(';'));
  lines.push(['Saldo Circulante Atual nos Cartões', report.cards.activeCardsCount, brl(report.cards.circulatingBalanceCents)].map(esc).join(';'));
  lines.push('');

  lines.push(['4. RESUMO DE TAXAS CORTEXKERME', 'TAXA (%)', 'VALOR (R$)'].map(esc).join(';'));
  lines.push(['Comissão Online (Já retida via Split Mercado Pago)', `${(report.fees.onlineFeePercent / 100).toFixed(2).replace('.', ',')}%`, brl(report.fees.onlineSplitFeeCents)].map(esc).join(';'));
  lines.push(['Comissão Caixa Físico (A faturar pós-evento)', `${(report.fees.physicalFeePercent / 100).toFixed(2).replace('.', ',')}%`, brl(report.fees.physicalFeeToInvoiceCents)].map(esc).join(';'));
  lines.push(['TOTAL TAXAS CORTEXKERME', '', brl(report.fees.totalCortexFeeCents)].map(esc).join(';'));
  lines.push(['RECEITA LÍQUIDA DA INSTITUIÇÃO', '', brl(report.fees.netInstitutionRevenueCents)].map(esc).join(';'));

  return '\uFEFF' + lines.join('\r\n');
}

module.exports = {
  REVERSAL_WINDOW_MS,
  formatBRL,
  calculateFeeCents,
  extractPublicToken,
  resolveCardForCashier,
  chargeStallSale,
  reverseStallSale,
  rechargePhysicalCard,
  refundPhysicalCard,
  transferLostCard,
  getCashierSessionSummary,
  closeCashierSession,
  closeEventAndConvertResiduals,
  getEventFinancialReport,
  sanitizeCsvCell,
  generateFinancialReportCsv,
};
