'use strict';

const { env } = require('../../config/env');
const { AppError } = require('../../lib/errors');

const MIN_CREDIT_CARD_RECHARGE_CENTS = 2500; // R$ 25,00 mínimo para Cartão de Crédito

/**
 * Fórmula exata de Gross-Up em centavos inteiros:
 * chargedTotalCents = Math.ceil(((creditAmountCents + fixedFeeCents) * 10000) / (10000 - percentBps))
 */
function calculateGrossUpTotalCents({ creditAmountCents, fixedFeeCents = 0, percentBps = 0 }) {
  if (!Number.isInteger(creditAmountCents) || creditAmountCents <= 0) {
    throw new AppError('creditAmountCents deve ser um inteiro positivo.', 400, 'INVALID_CREDIT_AMOUNT');
  }
  if (!Number.isInteger(fixedFeeCents) || fixedFeeCents < 0) {
    throw new AppError('fixedFeeCents inválido.', 400, 'INVALID_FIXED_FEE');
  }
  if (!Number.isInteger(percentBps) || percentBps < 0 || percentBps >= 10000) {
    throw new AppError('percentBps inválido.', 400, 'INVALID_PERCENT_BPS');
  }

  return Math.ceil(((creditAmountCents + fixedFeeCents) * 10000) / (10000 - percentBps));
}

/**
 * Calcula a Taxa de Conveniência Pix (Woovi) com piso mínimo (ex: 50 centavos)
 * e teto máximo (ex: 500 centavos), garantindo invariante:
 * chargedTotalCents - tarifaRealWoovi >= creditAmountCents
 */
function calculateWooviPixGrossUp(
  creditAmountCents,
  {
    percentBps = env.WOOVI_PIX_FEE_BPS,
    minFeeCents = env.WOOVI_PIX_MIN_FEE_CENTS,
    maxFeeCents = env.WOOVI_PIX_MAX_FEE_CENTS,
  } = {}
) {
  const proportionalTotal = calculateGrossUpTotalCents({
    creditAmountCents,
    fixedFeeCents: 0,
    percentBps,
  });
  const proportionalFee = proportionalTotal - creditAmountCents;

  let convenienceFeeCents = Math.min(maxFeeCents, Math.max(minFeeCents, proportionalFee));
  let chargedTotalCents = creditAmountCents + convenienceFeeCents;

  // Verificação estrita de invariante contra a tarifa real cobrada pela Woovi sobre chargedTotalCents
  const computeActualWooviFee = (totalCents) =>
    Math.min(
      maxFeeCents,
      Math.max(minFeeCents, Math.round((totalCents * percentBps) / 10000))
    );

  let actualGatewayFeeCents = computeActualWooviFee(chargedTotalCents);
  while (chargedTotalCents - actualGatewayFeeCents < creditAmountCents) {
    convenienceFeeCents += 1;
    chargedTotalCents = creditAmountCents + convenienceFeeCents;
    actualGatewayFeeCents = computeActualWooviFee(chargedTotalCents);
  }

  return {
    convenienceFeeCents,
    chargedTotalCents,
    gatewayFeeEstimateCents: actualGatewayFeeCents,
  };
}

/**
 * Calcula a Taxa de Conveniência para Cartão de Crédito (Asaas) via Gross-Up exato:
 * chargedTotalCents = Math.ceil(((creditAmountCents + fixedFeeCents) * 10000) / (10000 - percentBps))
 */
function calculateAsaasCardGrossUp(
  creditAmountCents,
  {
    fixedFeeCents = env.ASAAS_CARD_FIXED_FEE_CENTS,
    percentBps = env.ASAAS_CARD_PERCENT_BPS,
  } = {}
) {
  if (creditAmountCents < MIN_CREDIT_CARD_RECHARGE_CENTS) {
    throw new AppError(
      'Pagamentos com Cartão de Crédito estão disponíveis apenas para recargas a partir de R$ 25,00. Para valores menores, utilize Pix.',
      400,
      'CREDIT_CARD_MIN_AMOUNT',
      { minCreditCardCents: MIN_CREDIT_CARD_RECHARGE_CENTS }
    );
  }

  let chargedTotalCents = calculateGrossUpTotalCents({
    creditAmountCents,
    fixedFeeCents,
    percentBps,
  });

  const computeActualAsaasFee = (totalCents) =>
    fixedFeeCents + Math.round((totalCents * percentBps) / 10000);

  let actualGatewayFeeCents = computeActualAsaasFee(chargedTotalCents);
  while (chargedTotalCents - actualGatewayFeeCents < creditAmountCents) {
    chargedTotalCents += 1;
    actualGatewayFeeCents = computeActualAsaasFee(chargedTotalCents);
  }

  return {
    convenienceFeeCents: chargedTotalCents - creditAmountCents,
    chargedTotalCents,
    gatewayFeeEstimateCents: actualGatewayFeeCents,
  };
}

/**
 * Calcula breakdown completo de checkout online (Gross-Up + Split sem bitributação):
 * - creditAmountCents: valor líquido que entra no Cartão QR do participante
 * - convenienceFeeCents: taxa de conveniência paga pelo participante (cobre 100% do gateway)
 * - chargedTotalCents: valor total cobrado no Pix ou Cartão
 * - cortexFeeCents: comissão contratual da Cortex sobre creditAmountCents
 * - organizerNetCents: valor líquido do organizador (creditAmountCents - cortexFeeCents)
 */
function calculateCheckoutBreakdown({
  creditAmountCents,
  paymentMethod = 'PIX',
  onlineFeePercent = 400,
  gatewayConfig = {},
}) {
  if (!Number.isInteger(creditAmountCents) || creditAmountCents <= 0) {
    throw new AppError('Valor de recarga inválido.', 400, 'INVALID_CREDIT_AMOUNT');
  }
  if (!Number.isInteger(onlineFeePercent) || onlineFeePercent < 0 || onlineFeePercent > 10000) {
    throw new AppError('Taxa online contratual inválida.', 400, 'INVALID_ONLINE_FEE');
  }

  let grossUp;
  if (paymentMethod === 'PIX') {
    grossUp = calculateWooviPixGrossUp(creditAmountCents, gatewayConfig.woovi);
  } else if (paymentMethod === 'CREDIT_CARD') {
    grossUp = calculateAsaasCardGrossUp(creditAmountCents, gatewayConfig.asaas);
  } else {
    throw new AppError('Meio de pagamento online inválido.', 400, 'INVALID_PAYMENT_METHOD');
  }

  const cortexFeeCents = Math.round((creditAmountCents * onlineFeePercent) / 10000);
  const organizerNetCents = creditAmountCents - cortexFeeCents;

  return {
    paymentMethod,
    creditAmountCents,
    convenienceFeeCents: grossUp.convenienceFeeCents,
    chargedTotalCents: grossUp.chargedTotalCents,
    gatewayFeeEstimateCents: grossUp.gatewayFeeEstimateCents,
    cortexFeeCents,
    organizerNetCents,
  };
}

module.exports = {
  MIN_CREDIT_CARD_RECHARGE_CENTS,
  calculateGrossUpTotalCents,
  calculateWooviPixGrossUp,
  calculateAsaasCardGrossUp,
  calculateCheckoutBreakdown,
};
