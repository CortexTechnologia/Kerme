import React from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  BarChart3,
  Building2,
  CheckCircle2,
  CreditCard,
  FileSpreadsheet,
  Lock,
  Printer,
  QrCode,
  ShieldCheck,
  Smartphone,
  Store,
  Wallet,
  Zap,
} from 'lucide-react';
import { getHomeRouteForRole, useAuth } from '../context/AuthContext';
import KermeLogo from '../components/KermeLogo';

const STEPS = [
  {
    number: '01',
    icon: Building2,
    title: 'Cadastre com CNPJ',
    description:
      'Crie a conta da paróquia, associação ou produtora usando o CNPJ. Ative Pix e Cartão em 1 etapa sem burocracia.',
  },
  {
    number: '02',
    icon: Printer,
    title: 'Imprima os cartões QR',
    description:
      'Gere lotes de até 500 cartões com tokens criptográficos únicos e imprima direto em folha A4 pronta para corte.',
  },
  {
    number: '03',
    icon: Store,
    title: 'Cobre em menos de 3s',
    description:
      'Recargas via Pix Online, Cartão de Crédito ou Caixa Físico. Nas barracas, basta escolher os itens e ler o QR Code.',
  },
  {
    number: '04',
    icon: FileSpreadsheet,
    title: 'Feche com transparência',
    description:
      'Dashboard ao vivo por barraca, fechamento de turnos de caixa, doação residual atômica e prestação de contas em CSV.',
  },
];

const SECURITY_PILLARS = [
  {
    icon: Lock,
    title: 'Livro-razão atômico em centavos',
    description:
      'Todo débito usa trava condicional no banco de dados e chave de idempotência. Saldo nunca fica negativo, mesmo com Wi-Fi instável.',
  },
  {
    icon: ShieldCheck,
    title: 'Split direto sem bitributação',
    description:
      'Repasse automático via Woovi (Pix D+0) e Asaas (Cartão) com taxa de conveniência calculada por Gross-Up exato em inteiros.',
  },
  {
    icon: CreditCard,
    title: 'Proteção PCI e AES-256-GCM',
    description:
      'Nenhum dado bruto de cartão (PAN/CVV) trafega no servidor Node.js. Chaves de subconta ficam cifradas com AES-256-GCM.',
  },
];

export default function LandingPage() {
  const { user } = useAuth();
  const dashboardRoute = user ? getHomeRouteForRole(user.role) : '/login';

  return (
    <div className="min-h-screen bg-wise-canvas text-wise-ink flex flex-col">
      {/* Navbar fixa limpa e de alto contraste */}
      <header className="sticky top-0 z-40 bg-wise-forest text-white border-b border-white/10">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3.5 sm:px-6">
          <Link to="/" className="flex items-center gap-3 min-w-0">
            <KermeLogo className="h-10 w-10 shrink-0" />
            <div className="min-w-0 leading-tight">
              <span className="block text-base font-extrabold tracking-tight text-white">
                Cortex<span className="text-wise-lime">Kerme</span>
              </span>
              <span className="block text-[11px] font-medium text-white/70">
                por Cortex Technologia
              </span>
            </div>
          </Link>

          <nav
            className="hidden md:flex items-center gap-7 text-xs font-bold text-white/85"
            aria-label="Seções da página"
          >
            <a href="#como-funciona" className="hover:text-wise-lime transition">
              Como funciona
            </a>
            <a href="#sobre-cortex" className="hover:text-wise-lime transition">
              Sobre a Cortex
            </a>
            <a href="#seguranca" className="hover:text-wise-lime transition">
              Segurança
            </a>
          </nav>

          <div className="flex items-center gap-2 sm:gap-3">
            {user ? (
              <Link
                to={dashboardRoute}
                className="inline-flex min-h-[42px] items-center gap-2 rounded-full bg-wise-lime px-5 py-2 text-xs font-extrabold text-wise-forest hover:bg-wise-lime-hover transition"
              >
                Acessar meu painel
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            ) : (
              <>
                <Link
                  to="/login"
                  className="inline-flex min-h-[42px] items-center justify-center rounded-full border border-white/25 px-4 py-2 text-xs font-bold text-white hover:bg-white hover:text-wise-forest transition"
                >
                  Entrar
                </Link>
                <Link
                  to="/cadastro"
                  className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-full bg-wise-lime px-4 sm:px-5 py-2 text-xs font-extrabold text-wise-forest hover:bg-wise-lime-hover transition"
                >
                  Cadastrar CNPJ
                  <ArrowRight className="h-3.5 w-3.5 hidden sm:inline" aria-hidden="true" />
                </Link>
              </>
            )}
          </div>
        </div>
      </header>

      <main className="flex-1">
        {/* HERO EDITORIAL FINTECH */}
        <section className="bg-wise-forest text-white pt-12 pb-16 sm:pt-16 sm:pb-24">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
            <div className="lg:col-span-7 space-y-6">
              <div className="inline-flex items-center gap-2 rounded-full bg-wise-forest-soft border border-white/10 px-3.5 py-1.5 text-xs font-bold text-wise-lime">
                <span className="h-2 w-2 rounded-full bg-wise-lime" aria-hidden="true" />
                Plataforma Cashless SaaS • Cortex Technologia
              </div>

              <h1 className="text-4xl sm:text-5xl lg:text-[54px] font-extrabold tracking-tight leading-[1.06] text-white">
                O fim das fichas de papel na sua{' '}
                <span className="text-wise-lime">quermesse e evento.</span>
              </h1>

              <p className="max-w-xl text-base sm:text-lg leading-relaxed text-white/80">
                O <strong className="text-white">CortexKerme</strong> unifica recargas online
                (Pix D+0 e Cartão de Crédito com Split automático) e Caixa Físico em um único
                cartão QR Code auditável, rápido nas filas e transparente na prestação de contas.
              </p>

              <div className="flex flex-col sm:flex-row gap-3 pt-1">
                <Link
                  to={user ? dashboardRoute : '/cadastro'}
                  className="inline-flex min-h-[54px] items-center justify-center gap-2 rounded-full bg-wise-lime px-7 py-3.5 text-sm font-extrabold text-wise-forest hover:bg-wise-lime-hover transition"
                >
                  {user ? 'Ir para o painel' : 'Cadastrar instituição (CNPJ)'}
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>
                {!user && (
                  <Link
                    to="/login"
                    className="inline-flex min-h-[54px] items-center justify-center gap-2 rounded-full border border-white/25 px-7 py-3.5 text-sm font-bold text-white hover:bg-white/10 transition"
                  >
                    Já tenho conta — Entrar
                  </Link>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-x-6 gap-y-2 pt-2 text-xs font-semibold text-white/75">
                <span className="inline-flex items-center gap-1.5">
                  <CheckCircle2 className="h-4 w-4 text-wise-lime" aria-hidden="true" />
                  Exclusivo para CNPJs (Paróquias, ONGs e Empresas)
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <CheckCircle2 className="h-4 w-4 text-wise-lime" aria-hidden="true" />
                  Roda no celular dos voluntários (PWA)
                </span>
              </div>
            </div>

            {/* Preview visual realista do produto (Cartão + Livro-Razão ao vivo) */}
            <div className="lg:col-span-5">
              <div className="rounded-3xl bg-wise-forest-soft border border-white/15 p-6 space-y-5">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-wise-lime text-wise-forest">
                      <QrCode className="h-5 w-5" aria-hidden="true" />
                    </div>
                    <div className="min-w-0">
                      <p className="truncate text-[11px] font-bold uppercase tracking-wider text-wise-lime">
                        Cartão Cashless Ativo
                      </p>
                      <p className="truncate text-sm font-extrabold text-white">
                        Quermesse São José • KRM-4829
                      </p>
                    </div>
                  </div>
                  <span className="rounded-full bg-wise-lime px-2.5 py-0.5 text-[10px] font-extrabold text-wise-forest">
                    AO VIVO
                  </span>
                </div>

                <div className="rounded-2xl bg-wise-forest border border-white/10 p-5">
                  <p className="text-xs font-medium text-white/75">Saldo disponível no cartão</p>
                  <p className="mt-1 text-4xl font-extrabold tracking-tight text-white tabular-money">
                    R$ 85,00
                  </p>
                  <div className="mt-3 flex items-center justify-between text-[11px] text-white/70">
                    <span>Participante consulta sem login</span>
                    <span className="font-mono font-bold text-wise-lime">Pix D+0 + Cartão</span>
                  </div>
                </div>

                <div className="space-y-2.5 text-xs">
                  <div className="flex items-center justify-between rounded-xl bg-white/5 px-3.5 py-2.5 border border-white/10">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Zap className="h-4 w-4 shrink-0 text-wise-lime" aria-hidden="true" />
                      <span className="truncate font-semibold text-white">
                        Recarga Pix Online (Split)
                      </span>
                    </div>
                    <span className="font-extrabold text-wise-lime tabular-money">+ R$ 50,00</span>
                  </div>

                  <div className="flex items-center justify-between rounded-xl bg-white/5 px-3.5 py-2.5 border border-white/10">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Store className="h-4 w-4 shrink-0 text-white/75" aria-hidden="true" />
                      <span className="truncate font-semibold text-white">
                        Barraca do Pastel (2 itens)
                      </span>
                    </div>
                    <span className="font-extrabold text-white tabular-money">- R$ 25,00</span>
                  </div>

                  <div className="flex items-center justify-between rounded-xl bg-white/5 px-3.5 py-2.5 border border-white/10">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Wallet className="h-4 w-4 shrink-0 text-wise-lime" aria-hidden="true" />
                      <span className="truncate font-semibold text-white">
                        Caixa Físico — Dinheiro
                      </span>
                    </div>
                    <span className="font-extrabold text-wise-lime tabular-money">+ R$ 60,00</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* FAIXA DE INDICADORES OPERACIONAIS */}
        <section className="border-b border-wise-border bg-white">
          <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 grid grid-cols-2 lg:grid-cols-4 gap-6">
            <div>
              <p className="text-3xl font-extrabold tracking-tight text-wise-forest tabular-money">
                &lt; 3s
              </p>
              <p className="mt-1 text-xs font-semibold text-wise-muted">
                Cobrança por cliente na barraca com câmera traseira e bip sonoro
              </p>
            </div>
            <div>
              <p className="text-3xl font-extrabold tracking-tight text-wise-forest tabular-money">
                D+0
              </p>
              <p className="mt-1 text-xs font-semibold text-wise-muted">
                Liquidação Pix instantânea com Split direto para a instituição
              </p>
            </div>
            <div>
              <p className="text-3xl font-extrabold tracking-tight text-wise-forest tabular-money">
                100%
              </p>
              <p className="mt-1 text-xs font-semibold text-wise-muted">
                Livro-razão auditável unificando Pix, Cartão, Dinheiro e Maquininha
              </p>
            </div>
            <div>
              <p className="text-3xl font-extrabold tracking-tight text-wise-forest tabular-money">
                0
              </p>
              <p className="mt-1 text-xs font-semibold text-wise-muted">
                Fichas de papel, erro de troco ou divergência no fechamento
              </p>
            </div>
          </div>
        </section>

        {/* COMO FUNCIONA */}
        <section id="como-funciona" className="py-16 sm:py-20">
          <div className="mx-auto max-w-6xl px-4 sm:px-6">
            <div className="max-w-2xl">
              <p className="text-xs font-extrabold uppercase tracking-wider text-wise-forest">
                Operação de ponta a ponta
              </p>
              <h2 className="mt-2 text-3xl sm:text-4xl font-extrabold tracking-tight text-wise-ink">
                Da criação do evento à prestação de contas final em 4 passos.
              </h2>
            </div>

            <div className="mt-10 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
              {STEPS.map((step) => {
                const Icon = step.icon;
                return (
                  <div
                    key={step.number}
                    className="rounded-3xl bg-white border border-wise-border p-6 flex flex-col justify-between"
                  >
                    <div>
                      <div className="flex items-center justify-between">
                        <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-wise-lime text-wise-forest">
                          <Icon className="h-5 w-5" aria-hidden="true" />
                        </div>
                        <span className="font-mono text-xs font-extrabold text-wise-muted">
                          {step.number}
                        </span>
                      </div>
                      <h3 className="mt-5 text-base font-extrabold text-wise-ink">
                        {step.title}
                      </h3>
                      <p className="mt-2 text-xs leading-relaxed text-wise-muted">
                        {step.description}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* SOBRE A CORTEX TECHNOLOGIA */}
        <section id="sobre-cortex" className="pb-16 sm:pb-20">
          <div className="mx-auto max-w-6xl px-4 sm:px-6">
            <div className="rounded-3xl bg-wise-forest text-white p-8 sm:p-12 grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
              <div className="lg:col-span-6 space-y-4">
                <p className="text-xs font-extrabold uppercase tracking-wider text-wise-lime">
                  Sobre a Cortex Technologia
                </p>
                <h2 className="text-3xl sm:text-4xl font-extrabold tracking-tight leading-tight text-white">
                  Engenharia financeira feita para eventos reais e lotados.
                </h2>
                <p className="text-sm leading-relaxed text-white/80">
                  A <strong className="text-white">Cortex Technologia</strong> desenvolve
                  plataformas SaaS de alta confiabilidade para meios de pagamento, controle
                  operacional e transparência contábil. Criamos o CortexKerme para que paróquias,
                  instituições beneficentes, feiras e produtoras tenham a mesma tecnologia cashless
                  de grandes festivais — sem aluguel de maquininhas proprietárias e sem perder
                  margem.
                </p>
              </div>

              <div className="lg:col-span-6 grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="rounded-2xl bg-wise-forest-soft border border-white/10 p-5">
                  <Smartphone className="h-5 w-5 text-wise-lime" aria-hidden="true" />
                  <h3 className="mt-3 text-sm font-extrabold text-white">
                    PWA Mobile-First
                  </h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-white/75">
                    Cada voluntário usa o próprio celular na barraca ou no caixa. Zero custo com
                    equipamento alugado.
                  </p>
                </div>

                <div className="rounded-2xl bg-wise-forest-soft border border-white/10 p-5">
                  <BarChart3 className="h-5 w-5 text-wise-lime" aria-hidden="true" />
                  <h3 className="mt-3 text-sm font-extrabold text-white">
                    Tesouraria em Tempo Real
                  </h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-white/75">
                    Acompanhe faturamento por barraca, ranking de produtos, saldo circulante e
                    conferência de caixa ao vivo.
                  </p>
                </div>

                <div className="rounded-2xl bg-wise-forest-soft border border-white/10 p-5 sm:col-span-2">
                  <Zap className="h-5 w-5 text-wise-lime" aria-hidden="true" />
                  <h3 className="mt-3 text-sm font-extrabold text-white">
                    Recarga Autônoma pelo Participante (Sem App e Sem Login)
                  </h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-white/75">
                    Basta apontar a câmera do celular para o cartão QR Code para consultar saldo,
                    ver o cardápio das barracas e recarregar na hora via Pix ou Cartão de Crédito.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* SEGURANÇA & AUDITORIA */}
        <section id="seguranca" className="pb-16 sm:pb-20">
          <div className="mx-auto max-w-6xl px-4 sm:px-6">
            <div className="max-w-2xl">
              <p className="text-xs font-extrabold uppercase tracking-wider text-wise-forest">
                Cibersegurança & Governança
              </p>
              <h2 className="mt-2 text-3xl font-extrabold tracking-tight text-wise-ink">
                Construído para proteger cada centavo da sua instituição.
              </h2>
            </div>

            <div className="mt-8 grid grid-cols-1 md:grid-cols-3 gap-5">
              {SECURITY_PILLARS.map((pillar) => {
                const Icon = pillar.icon;
                return (
                  <div
                    key={pillar.title}
                    className="rounded-3xl bg-white border border-wise-border p-6"
                  >
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-wise-lime-soft text-wise-forest">
                      <Icon className="h-5 w-5" aria-hidden="true" />
                    </div>
                    <h3 className="mt-4 text-base font-extrabold text-wise-ink">
                      {pillar.title}
                    </h3>
                    <p className="mt-2 text-xs leading-relaxed text-wise-muted">
                      {pillar.description}
                    </p>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* CTA FINAL */}
        <section className="pb-16 sm:pb-24">
          <div className="mx-auto max-w-6xl px-4 sm:px-6">
            <div className="rounded-3xl bg-wise-lime border border-wise-forest/15 p-8 sm:p-12 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
              <div className="max-w-xl">
                <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-wise-forest">
                  Pronto para levar sua próxima festa para o cashless?
                </h2>
                <p className="mt-2 text-sm font-medium text-wise-forest/85">
                  Cadastre sua instituição agora usando o CNPJ e configure seu primeiro evento em
                  minutos.
                </p>
              </div>
              <div className="flex flex-wrap gap-3 shrink-0">
                <Link
                  to={user ? dashboardRoute : '/cadastro'}
                  className="inline-flex min-h-[52px] items-center justify-center gap-2 rounded-full bg-wise-forest px-7 py-3 text-sm font-extrabold text-wise-lime hover:bg-wise-forest-hover transition"
                >
                  {user ? 'Ir para meu painel' : 'Criar conta com CNPJ'}
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>
                {!user && (
                  <Link
                    to="/login"
                    className="inline-flex min-h-[52px] items-center justify-center rounded-full bg-white px-6 py-3 text-sm font-extrabold text-wise-forest hover:bg-wise-canvas transition"
                  >
                    Fazer login
                  </Link>
                )}
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-wise-border bg-white">
        <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-wise-muted">
          <div className="flex items-center gap-2.5">
            <KermeLogo className="h-8 w-8 shrink-0" />
            <span>
              <strong className="text-wise-ink">CortexKerme</strong> — Desenvolvido por{' '}
              <strong className="text-wise-ink">Cortex Technologia</strong>
            </span>
          </div>
          <div className="flex items-center gap-5 font-bold">
            <Link to="/login" className="text-wise-forest hover:underline">
              Entrar
            </Link>
            <Link to="/cadastro" className="text-wise-forest hover:underline">
              Cadastro (CNPJ)
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
