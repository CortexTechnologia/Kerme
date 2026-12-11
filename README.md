# CortexKerme — Plataforma SaaS Cashless para Quermesses e Eventos

Desenvolvido pela **Cortex Technologia**, o **CortexKerme** é uma plataforma SaaS multi-tenant de pagamentos cashless via **Cartão QR Code** voltada para quermesses, festas paroquiais, feiras e eventos beneficentes ou comerciais.

Elimina 100% das fichas físicas de papel, unificando **recargas online híbridas (Pix D+0 via Woovi + Cartão de Crédito via Asaas com Taxa de Conveniência e Split automático)** e **recargas presenciais no Caixa Físico** em um único **livro-razão (ledger) imutável**, auditável e resistente a oscilações de rede em ambientes lotados.

> **Documentação Ilustrada em PDF:** consulte também o guia completo em [docs/CortexKerme-Documentacao-Tecnica.pdf](docs/CortexKerme-Documentacao-Tecnica.pdf).

---

## 1. Stack Tecnológica e Ferramentas Utilizadas

| Camada | Ferramentas & Padrões |
| :--- | :--- |
| **Backend & API** | Node.js 20 LTS, Express 4, **Prisma ORM 5.22**, PostgreSQL 16 (`postgres:16-alpine`), validação estrita `zod`, `helmet`, rate limiting granular por perfil, captura de `rawBody` para HMAC. |
| **Frontend PWA** | React 18 + Vite 5 + Tailwind CSS 3, identidade visual **Wise-Inspired** (`#9FE870` Bright Lime + `#163300` Forest Green — WCAG AAA) orientada pela skill **UI/UX Pro Max** (`.agents/skills/`), tipografia *Plus Jakarta Sans* + *JetBrains Mono* (`tabular-nums`), logo unificada **Kerme K** (`favicon.svg`, `manifest.json`, ícones PWA `192x192` e `512x512`). |
| **Leitura QR & Feedback** | `html5-qrcode` (câmera traseira `environment`), feedback em tela cheia (Bright Lime sucesso / Crimson erro), áudio sintetizado via **Web Audio API** (zero MP3 externo) e vibração tátil (`navigator.vibrate`). |
| **Pagamentos Online (Split Híbrido)** | **Woovi (OpenPix)** para **Pix D+0** com split automático + **Asaas** para **Cartão de Crédito tokenizado** em Subconta White-Label + **MockGatewayProvider** para sandbox local. |
| **Onboarding Zero-Fricção** | Consulta automática de CNPJ na **BrasilAPI** (`https://brasilapi.com.br/api/cnpj/v1/{cnpj}`) com validação matemática de dígitos verificadores e `AbortController` timeout + fallback de endereço para CPF via **ViaCEP** (`https://viacep.com.br/ws/{cep}/json/`). |
| **Segurança Financeira** | Centavos inteiros (`Int`), taxas em basis points (`Int`), débitos condicionais atômicos (`updateMany`), `idempotencyKey` `@unique`, criptografia **AES-256-GCM** para chaves de subconta Asaas (`TOKEN_ENCRYPTION_KEY`), webhooks validados com `crypto.timingSafeEqual` e tokenização de cartão estritamente no navegador (zero PAN/CVV trafegando no Node.js). |
| **Infra & Testes** | Multi-stage `Dockerfile` (`USER node`), `docker-compose.yml` isolado em `127.0.0.1`, proxy reverso Nginx HTTPS, suíte automatizada **Vitest + Supertest** (17 testes). |

---

## 2. Arquitetura Híbrida de Pagamentos, Gross-Up e Split

### Separação entre Crédito no Cartão QR e Total Pago (100% em Centavos `Int`)
* **`creditAmountCents`**: valor líquido creditado no saldo do cartão QR Code (`Card.balanceCents`) e base única da comissão da Cortex Technologia.
* **`convenienceFeeCents`**: taxa de conveniência repassada ao participante no checkout para cobrir 100% das tarifas do gateway (tarifa fixa + MDR), preservando integralmente a margem do Organizador e da Cortex.
* **`chargedTotalCents = creditAmountCents + convenienceFeeCents`**: total efetivamente cobrado na Woovi (Pix) ou no Asaas (Cartão).

### Fórmula de Gross-Up em Inteiros (`src/services/payments/feeCalculator.js`)
Para gateways com tarifa fixa `fixedFeeCents` e percentual `percentBps`:
```text
chargedTotalCents = Math.ceil(((creditAmountCents + fixedFeeCents) * 10000) / (10000 - percentBps))
```

* **Pix via Woovi (padrão `0,80%` = `80` bps, piso `R$ 0,50` e teto `R$ 5,00`):** garante sempre `convenienceFeeCents >= 50` e `chargedTotalCents - tarifaWoovi >= creditAmountCents`.
* **Cartão de Crédito via Asaas (padrão `R$ 0,49` fixo + `2,99%` MDR):** bloqueado automaticamente para recargas abaixo de **`R$ 25,00` (`2500` centavos)** — recargas menores ficam exclusivas no Pix.
* **Split Sem Bitributação no CNPJ/MEI da Cortex:**
  * `cortexFeeCents = Math.round((creditAmountCents * event.onlineFeePercent) / 10000)` cai direto na conta/carteira principal da **Cortex Technologia**.
  * `organizerNetCents = creditAmountCents - cortexFeeCents` cai direto na subconta Woovi (Pix) ou `asaasWalletId` da subconta Asaas (Cartão) do contratante.
  * O livro-razão (`Transaction`) credita **exclusivamente `creditAmountCents`** (`CREDIT_PIX` ou `CREDIT_ONLINE_CARD`) dentro de `prisma.$transaction`.

#### Exemplos Práticos (evento com comissão online de `4,00%`)

| Meio | Crédito no Cartão | Taxa de Conveniência | Total Pago pelo Participante | Split Cortex (4%) | Líquido Organizador |
| :--- | ---: | ---: | ---: | ---: | ---: |
| **Pix (Woovi)** | R$ 20,00 | R$ 0,50 (piso) | **R$ 20,50** | R$ 0,80 | R$ 19,20 |
| **Pix (Woovi)** | R$ 100,00 | R$ 0,81 | **R$ 100,81** | R$ 4,00 | R$ 96,00 |
| **Pix (Woovi)** | R$ 1.000,00 | R$ 5,00 (teto) | **R$ 1.005,00** | R$ 40,00 | R$ 960,00 |
| **Cartão (Asaas)** | R$ 50,00 | R$ 2,05 | **R$ 52,05** | R$ 2,00 | R$ 48,00 |
| **Cartão (Asaas)** | < R$ 25,00 | *Bloqueado* | *Exclusivo no Pix* | — | — |

---

## 3. Onboarding Zero-Fricção em 1 Etapa (`/admin` -> `POST /api/admin/payment-setup`)

Na aba **Configuração Financeira & Regras** do painel `/admin`, o `EVENT_ADMIN` preenche apenas:
1. **CNPJ da Instituição** (14 dígitos) — o sistema consulta automaticamente `GET /api/admin/lookup/cnpj/:cnpj` (**BrasilAPI**), exibe a **Razão Social** para confirmação visual e hidrata silenciosamente CEP, logradouro, número, bairro, UF e telefone. *(Se for **CPF**, exibe apenas Nome Completo + CEP com busca automática via **ViaCEP** + Número).*
2. **Tipo e Valor da Chave Pix** do mesmo titular (com atalho de 1 clique *"Usar este CNPJ/CPF como Chave Pix"*).
3. Ao clicar em **Ativar Recebimentos**, o backend executa em **paralelo (`Promise.all`)** e de forma **idempotente**:
   * **Woovi:** cria/vincula a subconta enviando `name` e `pixKey`, salvando `wooviSubaccountId` e `wooviPixKey`.
   * **Asaas:** cria a subconta white-label (`POST /v3/accounts`) usando os dados hidratados + e-mail do `EVENT_ADMIN` logado + `incomeValue: 10000`, salvando `asaasWalletId` e `asaasSubaccountApiKeyEncrypted` (criptografada com **AES-256-GCM**).
   * Se alguma subconta já existir para a organização, ela é reutilizada sem duplicação.

---

## 4. Perfis de Acesso (RBAC) e Rotas

| Perfil | Rotas | Principais Funcionalidades |
| :--- | :--- | :--- |
| **`SUPER_ADMIN`** | `/master` | Gestão de Organizações e Eventos, definição de taxas contratuais (`onlineFeePercent` e `physicalFeePercent`) e painel financeiro global (Split online vs. comissão física a faturar). |
| **`EVENT_ADMIN`** | `/admin`, `/admin/events/:eventId/print-cards` | Onboarding Zero-Fricção (Woovi + Asaas), cadastro de barracas/produtos/operadores, geração de lotes de até 500 cartões QR com impressão em folha A4, dashboard em tempo real, fechamento do evento com conversão atômica em `RESIDUAL_DONATION` e relatório final (impressão + CSV). |
| **`CASHIER`** | `/caixa` | Abertura/fechamento de turno (`CashierSession`) com conferência de gaveta e maquininhas, recarga presencial (`CASH`, `POS_DEBIT`, `POS_CREDIT`), reembolso (`REFUND_CASH`) e bloqueio/transferência atômica de cartão perdido (`TRANSFER_OUT`/`TRANSFER_IN`). |
| **`STALL_OPERATOR`** | `/barraca` | PDV mobile focado em cobrança em menos de 3 segundos via câmera traseira, feedback em tela cheia + áudio Web Audio API + vibração, e histórico das últimas 10 vendas com estorno em até 5 minutos (`CHARGE_REVERSAL`). |
| **`PARTICIPANT`** | `/c/:publicToken`, `/c/:publicToken/cardapio` | Sem login: saldo em tempo real, checkout **Pix (Woovi)** ou **Cartão de Crédito (Asaas tokenizado)** com detalhamento transparente da taxa de conveniência, extrato completo e página dedicada de **Cardápio e Atrações** (lista expansível por barraca com busca rápida e botão voltar). |

---

## 5. Setup Local Rápido (`GATEWAY_MOCK_MODE=true`)

### Opção A — Rodando com Docker Compose (Recomendado)
1. Copie e ajuste o arquivo `.env`:
   ```bash
   cp .env.example .env
   ```
   Para testes locais sem credenciais externas, configure no `.env`:
   ```env
   FRONTEND_URL=http://localhost:3006
   BACKEND_PUBLIC_URL=http://localhost:3006
   GATEWAY_MOCK_MODE=true
   SEED_DEMO_DATA=true
   ```
2. Suba o banco PostgreSQL 16 + aplicação unificada (aplicando migrations automaticamente):
   ```bash
   docker compose up -d --build
   ```
3. Verifique a saúde e popule o banco com o Master + Evento de demonstração:
   ```bash
   curl http://localhost:3006/health
   docker exec cortexkerme-app node prisma/seed.js
   ```
4. Acesse **http://localhost:3006**:
   * **Master:** `master@cortextechnologia.com.br` / senha definida em `SUPER_ADMIN_PASS`
   * **Admin da Paróquia:** `admin@paroquiasaojose.org.br` / `Admin@2026!`
   * **Caixa Físico:** `caixa@paroquiasaojose.org.br` / `Caixa@2026!`
   * **Operador de Barraca:** `barraca@paroquiasaojose.org.br` / `Barraca@2026!`

### Opção B — Desenvolvimento em Node.js Local + Testes
```bash
npm install
npm --prefix frontend install
npx prisma migrate deploy
npm run prisma:seed

# Testes automatizados (17 testes: concorrência, Gross-Up, BrasilAPI/ViaCEP, Woovi/Asaas webhooks)
npm test

# Desenvolvimento (Terminal 1: API na 3000 | Terminal 2: Vite na 5173)
npm run dev
npm run dev:frontend
```

---

## 6. Configuração de Produção nos Gateways (Woovi + Asaas)

Desative o modo sandbox no `.env` (`GATEWAY_MOCK_MODE=false`) e configure as chaves oficiais:

### 1) Woovi / OpenPix (Pix D+0 com Split)
* Crie sua conta empresarial na [Woovi](https://woovi.com) e gere um **AppID** com permissões de `charge` e `subaccount`.
* Configure no `.env`:
  ```env
  WOOVI_API_BASE_URL=https://api.woovi.com
  WOOVI_APP_ID=seu_app_id_woovi
  WOOVI_CORTEX_PIX_KEY=sua_chave_pix_cortex
  WOOVI_WEBHOOK_SECRET=seu_segredo_hmac_woovi
  WOOVI_PIX_FEE_BPS=80
  WOOVI_PIX_MIN_FEE_CENTS=50
  WOOVI_PIX_MAX_FEE_CENTS=500
  ```
* Cadastre o webhook no painel da Woovi apontando para:
  `https://SEU_DOMINIO/api/webhooks/woovi` (evento `OPENPIX:CHARGE_COMPLETED`).

### 2) Asaas (Cartão de Crédito com Split White-Label)
* Na conta master da Cortex Technologia no [Asaas](https://www.asaas.com), obtenha a **API Key Master**, o **Wallet ID** da Cortex e configure o token de autenticação dos webhooks.
* Configure no `.env`:
  ```env
  ASAAS_API_BASE_URL=https://api.asaas.com
  ASAAS_API_KEY=sua_api_key_master_asaas
  ASAAS_CORTEX_WALLET_ID=seu_wallet_id_cortex
  ASAAS_WEBHOOK_TOKEN=seu_token_secreto_webhook_asaas
  ASAAS_CARD_FIXED_FEE_CENTS=49
  ASAAS_CARD_PERCENT_BPS=299
  ```
* Cadastre o webhook no painel do Asaas apontando para:
  `https://SEU_DOMINIO/api/webhooks/asaas` (eventos `PAYMENT_CONFIRMED` e `PAYMENT_RECEIVED`, cabeçalho `asaas-access-token`).

---

## 7. Deploy em VPS Ubuntu com Docker + Nginx HTTPS

O `docker-compose.yml` vincula as portas exclusivamente em `127.0.0.1` (`5434` para PostgreSQL 16 e `3006` para a aplicação), convivendo sem conflito com outros serviços na mesma VPS.

> **Obrigatório:** utilize HTTPS (Certbot / Let's Encrypt) no Nginx para que iOS Safari e Android Chrome liberem a câmera traseira (`getUserMedia`) nos terminais `/barraca` e `/caixa`.

```nginx
server {
    listen 80;
    server_name kerme.cortextechnologia.com.br;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    server_name kerme.cortextechnologia.com.br;

    ssl_certificate     /etc/letsencrypt/live/kerme.cortextechnologia.com.br/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/kerme.cortextechnologia.com.br/privkey.pem;

    client_max_body_size 150k;

    location / {
        proxy_pass http://127.0.0.1:3006;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Connection "";
        proxy_read_timeout 60s;
        proxy_send_timeout 60s;
    }
}
```
