'use strict';

const crypto = require('crypto');

function deepClone(value) {
  if (value === null || value === undefined) return value;
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map(deepClone);
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = deepClone(v);
    }
    return out;
  }
  return value;
}

function makeP2002(target) {
  const err = new Error(`Unique constraint failed on the fields: (${target})`);
  err.code = 'P2002';
  err.meta = { target };
  return err;
}

function matchesScalar(actual, cond) {
  if (cond === undefined) return true;
  if (
    cond === null ||
    typeof cond !== 'object' ||
    cond instanceof Date
  ) {
    if (actual instanceof Date && cond instanceof Date) {
      return actual.getTime() === cond.getTime();
    }
    return actual === cond;
  }

  if ('in' in cond && !cond.in.includes(actual)) return false;
  if ('not' in cond && actual === cond.not) return false;
  if ('gte' in cond) {
    const a = actual instanceof Date ? actual.getTime() : actual;
    const b = cond.gte instanceof Date ? cond.gte.getTime() : cond.gte;
    if (!(a >= b)) return false;
  }
  if ('gt' in cond) {
    const a = actual instanceof Date ? actual.getTime() : actual;
    const b = cond.gt instanceof Date ? cond.gt.getTime() : cond.gt;
    if (!(a > b)) return false;
  }
  if ('lte' in cond) {
    const a = actual instanceof Date ? actual.getTime() : actual;
    const b = cond.lte instanceof Date ? cond.lte.getTime() : cond.lte;
    if (!(a <= b)) return false;
  }
  if ('lt' in cond) {
    const a = actual instanceof Date ? actual.getTime() : actual;
    const b = cond.lt instanceof Date ? cond.lt.getTime() : cond.lt;
    if (!(a < b)) return false;
  }
  if ('contains' in cond) {
    if (typeof actual !== 'string') return false;
    const hay = cond.mode === 'insensitive' ? actual.toLowerCase() : actual;
    const needle =
      cond.mode === 'insensitive'
        ? String(cond.contains).toLowerCase()
        : String(cond.contains);
    if (!hay.includes(needle)) return false;
  }
  return true;
}

/**
 * Implementação In-Memory transacional fiel ao Prisma 5.22 para testes automatizados
 * de integração e concorrência (com mutex serializado em $transaction e rollback atômico).
 */
function createInMemoryPrisma({ failHealthcheck = false } = {}) {
  let state = {
    organizations: [],
    users: [],
    events: [],
    stalls: [],
    stallOperators: [],
    products: [],
    cards: [],
    cashierSessions: [],
    paymentIntents: [],
    transactions: [],
    legalAcceptances: [],
  };

  let txQueue = Promise.resolve();
  let healthy = !failHealthcheck;

  function matchesWhere(tableName, row, where, db) {
    if (!where) return true;

    for (const [key, cond] of Object.entries(where)) {
      if (cond === undefined) continue;

      if (key === 'OR') {
        if (!cond.some((sub) => matchesWhere(tableName, row, sub, db))) {
          return false;
        }
        continue;
      }

      if (key === 'AND') {
        if (!cond.every((sub) => matchesWhere(tableName, row, sub, db))) {
          return false;
        }
        continue;
      }

      // Chaves compostas únicas do Prisma
      if (tableName === 'cards' && key === 'eventId_shortCode') {
        if (
          row.eventId !== cond.eventId ||
          row.shortCode !== cond.shortCode
        ) {
          return false;
        }
        continue;
      }

      if (tableName === 'stallOperators' && key === 'userId_stallId') {
        if (row.userId !== cond.userId || row.stallId !== cond.stallId) {
          return false;
        }
        continue;
      }

      // Filtro relacional Stall -> Event
      if (tableName === 'stalls' && key === 'event') {
        const ev = db.events.find((e) => e.id === row.eventId);
        if (!ev || !matchesWhere('events', ev, cond, db)) return false;
        continue;
      }

      if (!matchesScalar(row[key], cond)) {
        return false;
      }
    }

    return true;
  }

  function applyOrderBy(rows, orderBy) {
    if (!orderBy) return rows;
    const specs = Array.isArray(orderBy) ? orderBy : [orderBy];
    return [...rows].sort((a, b) => {
      for (const spec of specs) {
        const [field, dir] = Object.entries(spec)[0];
        const va = a[field] instanceof Date ? a[field].getTime() : a[field];
        const vb = b[field] instanceof Date ? b[field].getTime() : b[field];
        if (va < vb) return dir === 'desc' ? 1 : -1;
        if (va > vb) return dir === 'desc' ? -1 : 1;
      }
      return 0;
    });
  }

  function checkUniqueConstraints(tableName, row, db, ignoreRowRef = null) {
    const others = db[tableName].filter((r) => r !== ignoreRowRef);

    if (tableName === 'users') {
      if (others.some((u) => u.email === row.email)) throw makeP2002('email');
    } else if (tableName === 'events') {
      if (others.some((e) => e.slug === row.slug)) throw makeP2002('slug');
    } else if (tableName === 'cards') {
      if (others.some((c) => c.publicToken === row.publicToken)) {
        throw makeP2002('publicToken');
      }
      if (
        others.some(
          (c) => c.eventId === row.eventId && c.shortCode === row.shortCode
        )
      ) {
        throw makeP2002('eventId_shortCode');
      }
    } else if (tableName === 'stallOperators') {
      if (
        others.some(
          (so) => so.userId === row.userId && so.stallId === row.stallId
        )
      ) {
        throw makeP2002('userId_stallId');
      }
    } else if (tableName === 'paymentIntents') {
      if (others.some((p) => p.idempotencyKey === row.idempotencyKey)) {
        throw makeP2002('idempotencyKey');
      }
      if (
        row.mpPaymentId &&
        others.some((p) => p.mpPaymentId === row.mpPaymentId)
      ) {
        throw makeP2002('mpPaymentId');
      }
      if (
        row.gatewayPaymentId &&
        others.some((p) => p.gatewayPaymentId === row.gatewayPaymentId)
      ) {
        throw makeP2002('gatewayPaymentId');
      }
    } else if (tableName === 'transactions') {
      if (others.some((t) => t.idempotencyKey === row.idempotencyKey)) {
        throw makeP2002('idempotencyKey');
      }
    }
  }

  function hydrateRow(tableName, rawRow, args = {}, db) {
    if (!rawRow) return null;
    const row = deepClone(rawRow);
    const include = args.include || null;
    const select = args.select || null;

    const spec = include || select;
    if (spec) {
      if (tableName === 'organizations') {
        if (spec.users) {
          row.users = hydrateMany('users', db.users.filter((u) => u.organizationId === row.id), spec.users === true ? {} : spec.users, db);
        }
        if (spec.events) {
          row.events = hydrateMany('events', db.events.filter((e) => e.organizationId === row.id), spec.events === true ? {} : spec.events, db);
        }
        if (spec._count) {
          row._count = {
            events: db.events.filter((e) => e.organizationId === row.id).length,
            users: db.users.filter((u) => u.organizationId === row.id).length,
          };
        }
      }

      if (tableName === 'users') {
        if (spec.organization) {
          const org = db.organizations.find((o) => o.id === row.organizationId) || null;
          row.organization = org
            ? hydrateRow('organizations', org, spec.organization === true ? {} : spec.organization, db)
            : null;
        }
        if (spec.stallAssignments) {
          const sas = db.stallOperators.filter((so) => so.userId === row.id);
          row.stallAssignments = hydrateMany(
            'stallOperators',
            sas,
            spec.stallAssignments === true ? {} : spec.stallAssignments,
            db
          );
        }
      }

      if (tableName === 'events') {
        if (spec.organization) {
          const org = db.organizations.find((o) => o.id === row.organizationId) || null;
          row.organization = org
            ? hydrateRow('organizations', org, spec.organization === true ? {} : spec.organization, db)
            : null;
        }
        if (spec.stalls) {
          row.stalls = hydrateMany(
            'stalls',
            db.stalls.filter((s) => s.eventId === row.id),
            spec.stalls === true ? {} : spec.stalls,
            db
          );
        }
        if (spec.cashierSessions) {
          row.cashierSessions = hydrateMany(
            'cashierSessions',
            db.cashierSessions.filter((cs) => cs.eventId === row.id),
            spec.cashierSessions === true ? {} : spec.cashierSessions,
            db
          );
        }
        if (spec._count) {
          row._count = {
            cards: db.cards.filter((c) => c.eventId === row.id).length,
            stalls: db.stalls.filter((s) => s.eventId === row.id).length,
          };
        }
      }

      if (tableName === 'stalls') {
        if (spec.event) {
          const ev = db.events.find((e) => e.id === row.eventId) || null;
          row.event = ev
            ? hydrateRow('events', ev, spec.event === true ? {} : spec.event, db)
            : null;
        }
        if (spec.products) {
          row.products = hydrateMany(
            'products',
            db.products.filter((p) => p.stallId === row.id),
            spec.products === true ? {} : spec.products,
            db
          );
        }
        if (spec.operators) {
          row.operators = hydrateMany(
            'stallOperators',
            db.stallOperators.filter((so) => so.stallId === row.id),
            spec.operators === true ? {} : spec.operators,
            db
          );
        }
      }

      if (tableName === 'stallOperators') {
        if (spec.stall) {
          const st = db.stalls.find((s) => s.id === row.stallId) || null;
          row.stall = st
            ? hydrateRow('stalls', st, spec.stall === true ? {} : spec.stall, db)
            : null;
        }
        if (spec.user) {
          const usr = db.users.find((u) => u.id === row.userId) || null;
          row.user = usr
            ? hydrateRow('users', usr, spec.user === true ? {} : spec.user, db)
            : null;
        }
      }

      if (tableName === 'products') {
        if (spec.stall) {
          const st = db.stalls.find((s) => s.id === row.stallId) || null;
          row.stall = st
            ? hydrateRow('stalls', st, spec.stall === true ? {} : spec.stall, db)
            : null;
        }
      }

      if (tableName === 'cards') {
        if (spec.event) {
          const ev = db.events.find((e) => e.id === row.eventId) || null;
          row.event = ev
            ? hydrateRow('events', ev, spec.event === true ? {} : spec.event, db)
            : null;
        }
        if (spec.transactions) {
          row.transactions = hydrateMany(
            'transactions',
            db.transactions.filter((t) => t.cardId === row.id),
            spec.transactions === true ? {} : spec.transactions,
            db
          );
        }
        if (spec.paymentIntents) {
          row.paymentIntents = hydrateMany(
            'paymentIntents',
            db.paymentIntents.filter((pi) => pi.cardId === row.id),
            spec.paymentIntents === true ? {} : spec.paymentIntents,
            db
          );
        }
      }

      if (tableName === 'cashierSessions') {
        if (spec.operator) {
          const op = db.users.find((u) => u.id === row.operatorId) || null;
          row.operator = op
            ? hydrateRow('users', op, spec.operator === true ? {} : spec.operator, db)
            : null;
        }
        if (spec.event) {
          const ev = db.events.find((e) => e.id === row.eventId) || null;
          row.event = ev
            ? hydrateRow('events', ev, spec.event === true ? {} : spec.event, db)
            : null;
        }
        if (spec.transactions) {
          row.transactions = hydrateMany(
            'transactions',
            db.transactions.filter((t) => t.cashierSessionId === row.id),
            spec.transactions === true ? {} : spec.transactions,
            db
          );
        }
      }

      if (tableName === 'paymentIntents') {
        if (spec.event) {
          const ev = db.events.find((e) => e.id === row.eventId) || null;
          row.event = ev
            ? hydrateRow('events', ev, spec.event === true ? {} : spec.event, db)
            : null;
        }
        if (spec.card) {
          const cd = db.cards.find((c) => c.id === row.cardId) || null;
          row.card = cd
            ? hydrateRow('cards', cd, spec.card === true ? {} : spec.card, db)
            : null;
        }
      }

      if (tableName === 'transactions') {
        if (spec.card) {
          const cd = db.cards.find((c) => c.id === row.cardId) || null;
          row.card = cd
            ? hydrateRow('cards', cd, spec.card === true ? {} : spec.card, db)
            : null;
        }
        if (spec.stall) {
          const st = row.stallId ? db.stalls.find((s) => s.id === row.stallId) : null;
          row.stall = st
            ? hydrateRow('stalls', st, spec.stall === true ? {} : spec.stall, db)
            : null;
        }
        if (spec.event) {
          const ev = db.events.find((e) => e.id === row.eventId) || null;
          row.event = ev
            ? hydrateRow('events', ev, spec.event === true ? {} : spec.event, db)
            : null;
        }
        if (spec.operator) {
          const op = row.operatorId
            ? db.users.find((u) => u.id === row.operatorId)
            : null;
          row.operator = op
            ? hydrateRow('users', op, spec.operator === true ? {} : spec.operator, db)
            : null;
        }
        if (spec.relatedTransactions) {
          row.relatedTransactions = hydrateMany(
            'transactions',
            db.transactions.filter((t) => t.referenceTransactionId === row.id),
            spec.relatedTransactions === true ? {} : spec.relatedTransactions,
            db
          );
        }
      }
    }

    if (select) {
      const filtered = {};
      for (const [k, enabled] of Object.entries(select)) {
        if (enabled) filtered[k] = row[k];
      }
      return filtered;
    }

    return row;
  }

  function hydrateMany(tableName, rows, args = {}, db) {
    let list = rows.filter((r) => matchesWhere(tableName, r, args.where, db));
    list = applyOrderBy(list, args.orderBy);
    if (args.distinct && Array.isArray(args.distinct)) {
      const seen = new Set();
      list = list.filter((r) => {
        const key = args.distinct.map((f) => String(r[f])).join('|');
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    }
    if (typeof args.take === 'number') {
      list = list.slice(0, args.take);
    }
    return list.map((r) => hydrateRow(tableName, r, args, db));
  }

  function applyMutationData(target, data) {
    for (const [k, v] of Object.entries(data)) {
      if (v === undefined) continue;
      if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)) {
        if ('increment' in v) {
          target[k] = Number(target[k] || 0) + Number(v.increment);
          continue;
        }
        if ('decrement' in v) {
          target[k] = Number(target[k] || 0) - Number(v.decrement);
          continue;
        }
      }
      target[k] = deepClone(v);
    }
  }

  function buildDefaults(tableName, rawData) {
    const now = new Date();
    const base = { ...deepClone(rawData) };
    delete base.products;
    delete base.stallAssignments;

    if (tableName !== 'stallOperators' && !base.id) {
      base.id = crypto.randomUUID();
    }

    if (tableName === 'organizations') {
      return {
        email: null,
        phone: null,
        address: null,
        addressNumber: null,
        province: null,
        postalCode: null,
        bankCode: null,
        bankAgency: null,
        bankAccount: null,
        bankAccountDigit: null,
        bankAccountType: null,
        wooviSubaccountId: null,
        wooviPixKey: null,
        wooviPixKeyType: null,
        asaasAccountId: null,
        asaasWalletId: null,
        asaasSubaccountApiKeyEncrypted: null,
        onboardingCompletedAt: null,
        mpUserId: null,
        mpAccessTokenEnc: null,
        mpRefreshTokenEnc: null,
        mpTokenExpiresAt: null,
        createdAt: now,
        ...base,
      };
    }
    if (tableName === 'users') {
      return {
        organizationId: null,
        eventId: null,
        active: true,
        createdAt: now,
        ...base,
      };
    }
    if (tableName === 'events') {
      return {
        status: 'DRAFT',
        onlineFeePercent: 400,
        physicalFeePercent: 300,
        allowRefunds: false,
        minRechargeCents: 500,
        residualDonationMessage:
          'Saldos residuais serão convertidos em doação.',
        closedAt: null,
        createdAt: now,
        ...base,
      };
    }
    if (tableName === 'stalls') {
      return {
        active: true,
        createdAt: now,
        ...base,
      };
    }
    if (tableName === 'stallOperators') {
      return {
        createdAt: now,
        ...base,
      };
    }
    if (tableName === 'products') {
      return {
        color: null,
        icon: null,
        active: true,
        sortOrder: 0,
        createdAt: now,
        ...base,
      };
    }
    if (tableName === 'cards') {
      return {
        holderName: null,
        balanceCents: 0,
        status: 'ACTIVE',
        batchCode: null,
        createdAt: now,
        ...base,
      };
    }
    if (tableName === 'cashierSessions') {
      return {
        status: 'OPEN',
        expectedCashCents: null,
        expectedPosDebitCents: null,
        expectedPosCreditCents: null,
        countedCashCents: null,
        notes: null,
        openedAt: now,
        closedAt: null,
        ...base,
      };
    }
    if (tableName === 'paymentIntents') {
      return {
        paymentMethod: 'PIX',
        gateway: 'MOCK',
        gatewayPaymentId: null,
        mpPaymentId: null,
        creditAmountCents: 0,
        convenienceFeeCents: 0,
        chargedTotalCents: 0,
        cortexFeeCents: 0,
        organizerNetCents: 0,
        status: 'PENDING',
        qrCode: null,
        qrCodeBase64: null,
        expiresAt: null,
        paidAt: null,
        createdAt: now,
        ...base,
      };
    }
    if (tableName === 'transactions') {
      return {
        stallId: null,
        operatorId: null,
        cashierSessionId: null,
        paymentIntentId: null,
        referenceTransactionId: null,
        itemsJson: null,
        createdAt: now,
        ...base,
      };
    }
    if (tableName === 'legalAcceptances') {
      return {
        organizationId: null,
        userId: null,
        eventId: null,
        cardId: null,
        paymentIntentId: null,
        signerName: null,
        signerDocument: null,
        signerEmail: null,
        ipAddress: null,
        userAgent: null,
        metadataJson: null,
        acceptedAt: now,
        ...base,
      };
    }
    return base;
  }

  function buildDelegate(tableName, getDb) {
    return {
      async findUnique(args = {}) {
        const db = getDb();
        const found = db[tableName].find((r) =>
          matchesWhere(tableName, r, args.where, db)
        );
        return hydrateRow(tableName, found || null, args, db);
      },

      async findFirst(args = {}) {
        const list = hydrateMany(tableName, getDb()[tableName], { ...args, take: 1 }, getDb());
        return list[0] || null;
      },

      async findMany(args = {}) {
        const db = getDb();
        return hydrateMany(tableName, db[tableName], args, db);
      },

      async create(args = {}) {
        const db = getDb();
        const row = buildDefaults(tableName, args.data);
        checkUniqueConstraints(tableName, row, db);
        db[tableName].push(row);

        // Nested creates usados em Stall -> Products e User -> StallAssignments
        if (tableName === 'stalls' && args.data?.products?.create) {
          for (const p of args.data.products.create) {
            const prodRow = buildDefaults('products', { ...p, stallId: row.id });
            db.products.push(prodRow);
          }
        }
        if (tableName === 'users' && args.data?.stallAssignments?.create) {
          for (const sa of args.data.stallAssignments.create) {
            const saRow = buildDefaults('stallOperators', {
              ...sa,
              userId: row.id,
            });
            checkUniqueConstraints('stallOperators', saRow, db);
            db.stallOperators.push(saRow);
          }
        }

        return hydrateRow(tableName, row, args, db);
      },

      async createMany(args = {}) {
        const db = getDb();
        const items = args.data || [];
        for (const item of items) {
          const row = buildDefaults(tableName, item);
          checkUniqueConstraints(tableName, row, db);
          db[tableName].push(row);
        }
        return { count: items.length };
      },

      async update(args = {}) {
        const db = getDb();
        const target = db[tableName].find((r) =>
          matchesWhere(tableName, r, args.where, db)
        );
        if (!target) {
          const err = new Error(`Record to update not found in ${tableName}`);
          err.code = 'P2025';
          throw err;
        }
        const preview = deepClone(target);
        applyMutationData(preview, args.data || {});
        checkUniqueConstraints(tableName, preview, db, target);
        applyMutationData(target, args.data || {});
        return hydrateRow(tableName, target, args, db);
      },

      async updateMany(args = {}) {
        const db = getDb();
        // Simula latência de I/O entre leituras e locks de linha para exercitar race conditions reais
        await new Promise((r) => setImmediate(r));
        const targets = db[tableName].filter((r) =>
          matchesWhere(tableName, r, args.where, db)
        );
        for (const t of targets) {
          applyMutationData(t, args.data || {});
        }
        return { count: targets.length };
      },

      async deleteMany(args = {}) {
        const db = getDb();
        const before = db[tableName].length;
        db[tableName] = db[tableName].filter(
          (r) => !matchesWhere(tableName, r, args.where, db)
        );
        return { count: before - db[tableName].length };
      },

      async upsert(args = {}) {
        const db = getDb();
        const existing = db[tableName].find((r) =>
          matchesWhere(tableName, r, args.where, db)
        );
        if (existing) {
          applyMutationData(existing, args.update || {});
          return hydrateRow(tableName, existing, args, db);
        }
        return this.create({
          data: args.create,
          include: args.include,
          select: args.select,
        });
      },
    };
  }

  function makeClientForGetter(getDb) {
    return {
      organization: buildDelegate('organizations', getDb),
      user: buildDelegate('users', getDb),
      event: buildDelegate('events', getDb),
      stall: buildDelegate('stalls', getDb),
      stallOperator: buildDelegate('stallOperators', getDb),
      product: buildDelegate('products', getDb),
      card: buildDelegate('cards', getDb),
      cashierSession: buildDelegate('cashierSessions', getDb),
      paymentIntent: buildDelegate('paymentIntents', getDb),
      transaction: buildDelegate('transactions', getDb),
      legalAcceptance: buildDelegate('legalAcceptances', getDb),
    };
  }

  const rootClient = {
    ...makeClientForGetter(() => state),

    setHealthy(isHealthy) {
      healthy = isHealthy;
    },

    async $queryRaw() {
      if (!healthy) {
        throw new Error('Database connection refused');
      }
      return [{ '?column?': 1 }];
    },

    async $disconnect() {},

    async $transaction(fnOrArray) {
      // Executa cada transação de forma atômica com snapshot + rollback integral em caso de falha
      let release;
      const prev = txQueue;
      txQueue = new Promise((resolve) => {
        release = resolve;
      });

      await prev;
      const workingCopy = deepClone(state);
      const txClient = makeClientForGetter(() => workingCopy);

      try {
        let result;
        if (typeof fnOrArray === 'function') {
          result = await fnOrArray(txClient);
        } else {
          result = await Promise.all(fnOrArray);
        }
        state = workingCopy;
        return result;
      } finally {
        release();
      }
    },
  };

  return rootClient;
}

module.exports = { createInMemoryPrisma };
