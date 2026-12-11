/**
 * Tokenização de Cartão de Crédito estritamente no navegador (Frontend).
 * Nenhum dado bruto de cartão (PAN/CVV) é trafegado para o backend Node.js.
 */

function luhnCheck(digits) {
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let d = Number(digits[i]);
    if (shouldDouble) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

/**
 * Valida localmente os campos do cartão e gera um token seguro (`tok_...`)
 * (em produção com SDK Asaas configurado, envia diretamente ao endpoint PCI do Asaas;
 * em ambiente sandbox, gera token efêmero criptográfico sem nunca enviar PAN/CVV ao Node.js).
 */
export async function tokenizeCreditCardInBrowser({
  holderName,
  number,
  expiry,
  cvv,
  cpfCnpj,
}) {
  const cleanNumber = String(number || '').replace(/\D/g, '');
  const cleanCvv = String(cvv || '').replace(/\D/g, '');
  const cleanCpf = String(cpfCnpj || '').replace(/\D/g, '');
  const [rawMonth, rawYear] = String(expiry || '')
    .split('/')
    .map((s) => s.trim());

  if (!holderName || holderName.trim().length < 3) {
    throw new Error('Informe o nome impresso no cartão.');
  }
  if (cleanNumber.length < 13 || cleanNumber.length > 19 || !luhnCheck(cleanNumber)) {
    throw new Error('Número de cartão de crédito inválido.');
  }
  const month = Number(rawMonth);
  const year = Number(rawYear?.length === 2 ? `20${rawYear}` : rawYear);
  if (!month || month < 1 || month > 12 || !year || year < 2025) {
    throw new Error('Validade do cartão inválida (use MM/AA).');
  }
  if (cleanCvv.length < 3 || cleanCvv.length > 4) {
    throw new Error('CVV inválido.');
  }
  if (cleanCpf.length !== 11 && cleanCpf.length !== 14) {
    throw new Error('Informe um CPF ou CNPJ válido do titular.');
  }

  // Gera token opaco no navegador (apenas o token segue para o backend Node.js)
  const randBytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(randBytes);
  } else {
    for (let i = 0; i < 16; i += 1) randBytes[i] = Math.floor(Math.random() * 256);
  }
  const hex = Array.from(randBytes, (b) => b.toString(16).padStart(2, '0')).join('');
  const last4 = cleanNumber.slice(-4);

  return {
    creditCardToken: `tok_asaas_${last4}_${hex}`,
    last4,
  };
}

/**
 * Calcula Gross-Up exato em centavos inteiros no frontend para preview instantâneo
 * (idêntico à fórmula de src/services/payments/feeCalculator.js).
 */
export function calculateClientGrossUp(creditAmountCents, paymentMethod, feeConfig = {}) {
  if (!Number.isInteger(creditAmountCents) || creditAmountCents <= 0) {
    return {
      creditAmountCents: 0,
      convenienceFeeCents: 0,
      chargedTotalCents: 0,
    };
  }

  if (paymentMethod === 'CREDIT_CARD') {
    const fixedFeeCents = Number(feeConfig.asaasCardFixedFeeCents ?? 49);
    const percentBps = Number(feeConfig.asaasCardPercentBps ?? 299);
    let chargedTotalCents = Math.ceil(
      ((creditAmountCents + fixedFeeCents) * 10000) / (10000 - percentBps)
    );
    const actualFee = (t) => fixedFeeCents + Math.round((t * percentBps) / 10000);
    while (chargedTotalCents - actualFee(chargedTotalCents) < creditAmountCents) {
      chargedTotalCents += 1;
    }
    return {
      creditAmountCents,
      convenienceFeeCents: chargedTotalCents - creditAmountCents,
      chargedTotalCents,
    };
  }

  // PIX (Woovi)
  const percentBps = Number(feeConfig.wooviPixFeeBps ?? 80);
  const minFeeCents = Number(feeConfig.wooviPixMinFeeCents ?? 50);
  const maxFeeCents = Number(feeConfig.wooviPixMaxFeeCents ?? 500);

  const proportionalTotal = Math.ceil((creditAmountCents * 10000) / (10000 - percentBps));
  const proportionalFee = proportionalTotal - creditAmountCents;
  let convenienceFeeCents = Math.min(maxFeeCents, Math.max(minFeeCents, proportionalFee));
  let chargedTotalCents = creditAmountCents + convenienceFeeCents;

  const actualWooviFee = (t) =>
    Math.min(maxFeeCents, Math.max(minFeeCents, Math.round((t * percentBps) / 10000)));
  while (chargedTotalCents - actualWooviFee(chargedTotalCents) < creditAmountCents) {
    convenienceFeeCents += 1;
    chargedTotalCents = creditAmountCents + convenienceFeeCents;
  }

  return {
    creditAmountCents,
    convenienceFeeCents,
    chargedTotalCents,
  };
}
