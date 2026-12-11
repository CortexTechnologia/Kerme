/**
 * Formata centavos (Int) em Real Brasileiro (ex: 1250 -> "R$ 12,50").
 */
export function formatBRL(cents) {
  const safeCents = Number.isFinite(Number(cents)) ? Number(cents) : 0;
  return (safeCents / 100).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });
}

/**
 * Converte string digitada pelo usuário (ex: "12,50", "12.5", "20") em centavos inteiros.
 */
export function parseBRLToCents(raw) {
  if (raw === undefined || raw === null) return 0;
  const cleaned = String(raw)
    .trim()
    .replace(/[R$\s]/g, '');

  if (!cleaned) return 0;

  let normalized = cleaned;
  if (cleaned.includes(',') && cleaned.includes('.')) {
    // Ex: 1.250,50 -> 1250.50
    normalized = cleaned.replace(/\./g, '').replace(',', '.');
  } else if (cleaned.includes(',')) {
    normalized = cleaned.replace(',', '.');
  }

  const num = Number(normalized);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.round(num * 100);
}

/**
 * Formata basis points em percentual (ex: 400 -> "4,00%").
 */
export function formatBasisPoints(bp) {
  const safe = Number(bp || 0) / 100;
  return `${safe.toFixed(2).replace('.', ',')}%`;
}

/**
 * Converte percentual digitado (ex: "4,00" ou "3.5") em basis points inteiros (ex: 400, 350).
 */
export function parsePercentToBasisPoints(raw) {
  if (raw === undefined || raw === null || raw === '') return 0;
  const normalized = String(raw).trim().replace('%', '').replace(',', '.');
  const num = Number(normalized);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.round(num * 100);
}

/**
 * Formata data/hora curta no fuso local.
 */
export function formatDateTime(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Gera UUID v4 compatível inclusive com contextos HTTP locais em rede Wi-Fi.
 */
export function generateUUID() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export const TX_TYPE_META = {
  CREDIT_PIX: {
    label: 'Recarga Pix Online',
    sign: '+',
    badgeClass: 'bg-wise-lime-soft text-wise-forest',
    amountClass: 'text-wise-forest',
  },
  CREDIT_ONLINE_CARD: {
    label: 'Recarga Cartão Online',
    sign: '+',
    badgeClass: 'bg-wise-lime-soft text-wise-forest',
    amountClass: 'text-wise-forest',
  },
  CREDIT_CASH: {
    label: 'Recarga Caixa (Dinheiro)',
    sign: '+',
    badgeClass: 'bg-wise-lime-soft text-wise-forest',
    amountClass: 'text-wise-forest',
  },
  CREDIT_POS_DEBIT: {
    label: 'Recarga Caixa (Débito)',
    sign: '+',
    badgeClass: 'bg-wise-lime-soft text-wise-forest',
    amountClass: 'text-wise-forest',
  },
  CREDIT_POS_CREDIT: {
    label: 'Recarga Caixa (Crédito)',
    sign: '+',
    badgeClass: 'bg-wise-lime-soft text-wise-forest',
    amountClass: 'text-wise-forest',
  },
  DEBIT_SALE: {
    label: 'Compra em Barraca',
    sign: '-',
    badgeClass: 'bg-wise-canvas text-wise-ink border border-wise-border',
    amountClass: 'text-wise-ink',
  },
  CHARGE_REVERSAL: {
    label: 'Estorno de Compra',
    sign: '+',
    badgeClass: 'bg-wise-warning-soft text-wise-warning',
    amountClass: 'text-wise-forest',
  },
  REFUND_CASH: {
    label: 'Reembolso no Caixa',
    sign: '-',
    badgeClass: 'bg-wise-canvas text-wise-muted border border-wise-border',
    amountClass: 'text-wise-danger',
  },
  TRANSFER_OUT: {
    label: 'Transferência (Bloqueio)',
    sign: '-',
    badgeClass: 'bg-wise-danger-soft text-wise-danger',
    amountClass: 'text-wise-danger',
  },
  TRANSFER_IN: {
    label: 'Transferência Recebida',
    sign: '+',
    badgeClass: 'bg-wise-lime-soft text-wise-forest',
    amountClass: 'text-wise-forest',
  },
  RESIDUAL_DONATION: {
    label: 'Doação de Saldo Residual',
    sign: '-',
    badgeClass: 'bg-wise-forest text-wise-lime',
    amountClass: 'text-wise-forest',
  },
};
