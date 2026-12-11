'use strict';

const { env, assertProductionEnv } = require('./config/env');
const { prisma } = require('./lib/prisma');
const { createApp } = require('./app');

assertProductionEnv();

const app = createApp({ prisma });

const server = app.listen(env.PORT, '0.0.0.0', () => {
  console.log(
    `[CortexKerme] Servidor iniciado na porta ${env.PORT} (env=${env.NODE_ENV}, mockMP=${env.MP_MOCK_MODE})`
  );
});

let isShuttingDown = false;

async function gracefulShutdown(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`[CortexKerme] Sinal ${signal} recebido. Iniciando graceful shutdown...`);

  const forceExitTimer = setTimeout(() => {
    console.error('[CortexKerme] Timeout no graceful shutdown. Forçando encerramento.');
    process.exit(1);
  }, 10000);
  forceExitTimer.unref();

  server.close(async () => {
    try {
      await prisma.$disconnect();
      console.log('[CortexKerme] Conexões HTTP e Prisma encerradas com segurança.');
      process.exit(0);
    } catch (err) {
      console.error('[CortexKerme] Erro ao desconectar Prisma:', err);
      process.exit(1);
    }
  });
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
