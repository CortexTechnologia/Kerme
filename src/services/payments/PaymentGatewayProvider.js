'use strict';

/**
 * Contrato abstrato da camada Adapter de gateways de pagamento (Strategy/Adapter).
 */
class PaymentGatewayProvider {
  constructor(gatewayName) {
    this.gatewayName = gatewayName;
  }

  /**
   * Provisiona ou vincula subconta/recebedor do organizador no gateway.
   * @param {object} _orgData
   */
  async createSubaccount(_orgData) {
    throw new Error(`${this.gatewayName}: createSubaccount não implementado.`);
  }

  /**
   * Cria cobrança online com Split configurado.
   * @param {object} _intentData
   */
  async createCharge(_intentData) {
    throw new Error(`${this.gatewayName}: createCharge não implementado.`);
  }

  /**
   * Consulta o status oficial do pagamento diretamente na API do gateway.
   * @param {string} _gatewayPaymentId
   * @param {object} [_orgContext]
   */
  async fetchPaymentStatus(_gatewayPaymentId, _orgContext) {
    throw new Error(`${this.gatewayName}: fetchPaymentStatus não implementado.`);
  }

  /**
   * Valida autenticidade do webhook (timingSafeEqual) e normaliza o payload.
   * @param {object} _headers
   * @param {Buffer|string} _rawBody
   * @param {object} _parsedBody
   */
  verifyAndParseWebhook(_headers, _rawBody, _parsedBody) {
    throw new Error(`${this.gatewayName}: verifyAndParseWebhook não implementado.`);
  }
}

module.exports = { PaymentGatewayProvider };
