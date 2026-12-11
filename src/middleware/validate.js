'use strict';

const { AppError } = require('../lib/errors');

function validate(schema, source = 'body') {
  return (req, _res, next) => {
    const result = schema.safeParse(req[source]);
    if (!result.success) {
      const details = result.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      }));
      return next(
        new AppError(
          details[0]?.message || 'Dados enviados inválidos.',
          400,
          'VALIDATION_ERROR',
          { issues: details }
        )
      );
    }
    req[source] = result.data;
    return next();
  };
}

module.exports = { validate };
