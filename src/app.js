'use strict';

const fs = require('fs');
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const { env } = require('./config/env');
const { prisma: defaultPrisma } = require('./lib/prisma');
const { errorHandler } = require('./middleware/errorHandler');

const authRoutes = require('./routes/auth.routes');
const masterRoutes = require('./routes/master.routes');
const adminRoutes = require('./routes/admin.routes');
const mpRoutes = require('./routes/mp.routes');
const webhookRoutes = require('./routes/webhook.routes');
const cashierRoutes = require('./routes/cashier.routes');
const stallRoutes = require('./routes/stall.routes');
const publicRoutes = require('./routes/public.routes');

function createApp({ prisma = defaultPrisma } = {}) {
  const app = express();

  // Funciona corretamente atrás de proxy reverso Nginx
  app.set('trust proxy', 1);

  // Segurança HTTP com Helmet compatível com PWA, QR Codes inline (data:) e câmera
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
          imgSrc: ["'self'", 'data:', 'blob:'],
          mediaSrc: ["'self'", 'data:', 'blob:'],
          connectSrc: ["'self'"],
          workerSrc: ["'self'", 'blob:'],
          manifestSrc: ["'self'"],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
          frameAncestors: ["'none'"],
        },
      },
      crossOriginEmbedderPolicy: false,
    })
  );

  // CORS para desenvolvimento local (em produção o build unificado é same-origin)
  if (!env.isProd) {
    app.use(
      cors({
        origin: true,
        credentials: true,
      })
    );
  }

  // Injeta instância Prisma no request (facilita isolamento em testes automatizados)
  app.use((req, _res, next) => {
    req.prisma = prisma;
    next();
  });

  // Endpoint GET /health — isento de rate limiting
  app.get('/health', async (req, res) => {
    const timestamp = new Date().toISOString();
    try {
      await req.prisma.$queryRaw`SELECT 1`;
      return res.status(200).json({
        status: 'ok',
        database: 'connected',
        timestamp,
      });
    } catch (_err) {
      return res.status(503).json({
        status: 'error',
        database: 'disconnected',
        timestamp,
      });
    }
  });

  // Limite estrito de payload JSON (100kb) com captura de rawBody para validação HMAC de webhooks
  app.use(
    express.json({
      limit: '100kb',
      verify: (req, _res, buf) => {
        req.rawBody = buf;
      },
    })
  );
  app.use(express.urlencoded({ extended: false, limit: '100kb' }));

  // Rotas REST da API
  app.use('/api/auth', authRoutes);
  app.use('/api/master', masterRoutes);
  app.use('/api/admin', adminRoutes);
  app.use('/api/mp', mpRoutes);
  app.use('/api/webhooks', webhookRoutes);
  app.use('/api/cashier', cashierRoutes);
  app.use('/api/stall', stallRoutes);
  app.use('/api/public', publicRoutes);

  // 404 para rotas /api inexistentes
  app.use('/api', (_req, res) => {
    res.status(404).json({
      error: {
        code: 'ROUTE_NOT_FOUND',
        message: 'Endpoint de API não encontrado.',
      },
    });
  });

  // Servir arquivos estáticos do build do React (Stage 2 /app/public ou local /frontend/dist)
  const prodPublicDir = path.resolve(__dirname, '../public');
  const devDistDir = path.resolve(__dirname, '../frontend/dist');
  const staticDir = fs.existsSync(path.join(prodPublicDir, 'index.html'))
    ? prodPublicDir
    : fs.existsSync(path.join(devDistDir, 'index.html'))
      ? devDistDir
      : null;

  if (staticDir) {
    app.use(
      express.static(staticDir, {
        maxAge: env.isProd ? '1h' : 0,
        index: false,
      })
    );

    // Fallback SPA para todas as rotas do React (/master, /admin, /caixa, /barraca, /c/:publicToken)
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/') || req.path === '/health') {
        return next();
      }
      return res.sendFile(path.join(staticDir, 'index.html'));
    });
  }

  // Tratamento centralizado de erros
  app.use(errorHandler);

  return app;
}

module.exports = { createApp };
