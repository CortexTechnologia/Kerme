'use strict';

class AppError extends Error {
  /**
   * @param {string} message Mensagem legível para o usuário
   * @param {number} statusCode Código HTTP
   * @param {string} code Código semântico do erro
   * @param {object} [details] Metadados extras (ex: saldo atual e valor faltante)
   */
  constructor(message, statusCode = 400, code = 'BAD_REQUEST', details = undefined) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

module.exports = { AppError };
