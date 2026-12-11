'use strict';

const { AppError } = require('../lib/errors');
const { env } = require('../config/env');

function errorHandler(err, _req, res, _next) {
  if (err instanceof AppError) {
    return res.status(err.statusCode).json({
      error: {
        code: err.code,
        message: err.message,
        ...(err.details ? { details: err.details } : {}),
      },
    });
  }

  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({
      error: {
        code: 'PAYLOAD_TOO_LARGE',
        message: 'Payload excede o limite máximo permitido de 100kb.',
      },
    });
  }

  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({
      error: {
        code: 'INVALID_JSON',
        message: 'JSON malformado no corpo da requisição.',
      },
    });
  }

  if (!env.isTest) {
    console.error('[ErrorHandler]', err);
  }

  return res.status(500).json({
    error: {
      code: 'INTERNAL_SERVER_ERROR',
      message: 'Erro interno inesperado no servidor.',
    },
  });
}

module.exports = { errorHandler };
