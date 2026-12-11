import React, { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Building2, Lock, Mail, ShieldCheck } from 'lucide-react';
import { getHomeRouteForRole, useAuth } from '../context/AuthContext';
import KermeLogo from '../components/KermeLogo';

export default function LoginPage() {
  const { user, login } = useAuth();
  const navigate = useNavigate();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  if (user) {
    return <Navigate to={getHomeRouteForRole(user.role)} replace />;
  }

  const handleSubmit = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    setSubmitting(true);
    try {
      const loggedUser = await login(email.trim(), password);
      navigate(getHomeRouteForRole(loggedUser.role), { replace: true });
    } catch (err) {
      setErrorMsg(err.message || 'Falha ao autenticar.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen grid grid-cols-1 lg:grid-cols-12 bg-wise-canvas">
      {/* Painel Esquerdo Editorial Fintech (Forest Green + Bright Lime) */}
      <aside className="hidden lg:flex lg:col-span-5 flex-col justify-between bg-wise-forest text-white p-12">
        <Link to="/" className="inline-flex items-center gap-3 w-fit">
          <KermeLogo className="h-11 w-11 shrink-0" />
          <span className="text-xl font-extrabold tracking-tight">
            Cortex<span className="text-wise-lime">Kerme</span>
          </span>
        </Link>

        <div className="space-y-6 max-w-sm">
          <div className="inline-flex items-center gap-2 rounded-full bg-wise-forest-soft px-3.5 py-1.5 text-xs font-bold text-wise-lime">
            <span className="h-2 w-2 rounded-full bg-wise-lime" aria-hidden="true" />
            Cashless Auditável para Eventos
          </div>
          <h1 className="text-4xl font-extrabold tracking-tight leading-[1.1] text-white">
            Zero fichas de papel.
            <br />
            <span className="text-wise-lime">Controle total em tempo real.</span>
          </h1>
          <p className="text-sm leading-relaxed text-white/80">
            Recargas Pix com Split automático e Caixa Físico unificados em um único
            livro-razão imutável, rápido nas filas e transparente na prestação de contas.
          </p>
        </div>

        <div className="border-t border-white/15 pt-6 text-xs text-white/70">
          Tecnologia desenvolvida por{' '}
          <strong className="text-white">Cortex Technologia</strong>
        </div>
      </aside>

      {/* Painel Direito — Formulário Limpo de Alta Legibilidade */}
      <main className="lg:col-span-7 flex flex-col justify-center px-5 py-10 sm:px-12">
        <div className="mx-auto w-full max-w-md">
          <div className="flex items-center justify-between mb-6">
            <Link
              to="/"
              className="inline-flex items-center gap-1.5 text-xs font-bold text-wise-forest hover:underline"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              Voltar para a página inicial
            </Link>

            {/* Marca visível apenas no mobile */}
            <div className="flex items-center gap-2 lg:hidden">
              <KermeLogo className="h-8 w-8 shrink-0" />
              <span className="text-sm font-extrabold tracking-tight text-wise-ink">
                Cortex<span className="text-wise-forest">Kerme</span>
              </span>
            </div>
          </div>

          <div className="rounded-3xl bg-white p-7 sm:p-9 border border-wise-border">
            <h2 className="text-2xl font-extrabold tracking-tight text-wise-ink">
              Acessar operação
            </h2>
            <p className="mt-1.5 text-sm text-wise-muted">
              Entre com suas credenciais de Operador, Caixa, Tesouraria ou Master.
            </p>

            {errorMsg && (
              <div
                role="alert"
                className="mt-5 rounded-xl bg-wise-danger-soft border border-wise-danger/30 px-4 py-3 text-xs font-bold text-wise-danger"
              >
                {errorMsg}
              </div>
            )}

            <form onSubmit={handleSubmit} className="mt-6 space-y-4">
              <div>
                <label
                  htmlFor="login-email"
                  className="block text-xs font-bold text-wise-ink mb-1.5"
                >
                  E-mail
                </label>
                <div className="relative">
                  <Mail
                    className="pointer-events-none absolute left-3.5 top-3.5 h-4 w-4 text-wise-muted"
                    aria-hidden="true"
                  />
                  <input
                    id="login-email"
                    type="email"
                    required
                    autoComplete="username"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="operador@paroquia.org.br"
                    className="w-full min-h-[48px] rounded-xl border border-wise-border bg-white py-3 pl-10 pr-3.5 text-sm text-wise-ink placeholder:text-wise-muted/60 focus:border-wise-forest focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="login-password"
                  className="block text-xs font-bold text-wise-ink mb-1.5"
                >
                  Senha
                </label>
                <div className="relative">
                  <Lock
                    className="pointer-events-none absolute left-3.5 top-3.5 h-4 w-4 text-wise-muted"
                    aria-hidden="true"
                  />
                  <input
                    id="login-password"
                    type="password"
                    required
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full min-h-[48px] rounded-xl border border-wise-border bg-white py-3 pl-10 pr-3.5 text-sm text-wise-ink placeholder:text-wise-muted/60 focus:border-wise-forest focus:outline-none"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="mt-2 w-full min-h-[52px] inline-flex items-center justify-center gap-2 rounded-full bg-wise-lime px-6 py-3.5 text-sm font-extrabold text-wise-forest hover:bg-wise-lime-hover disabled:opacity-50 transition"
              >
                {submitting ? 'Autenticando...' : 'Entrar no CortexKerme'}
                {!submitting && <ArrowRight className="h-4 w-4" aria-hidden="true" />}
              </button>
            </form>

            <div className="mt-6 rounded-2xl bg-wise-canvas border border-wise-border p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <Building2
                  className="h-4 w-4 shrink-0 text-wise-forest mt-0.5"
                  aria-hidden="true"
                />
                <div className="text-xs">
                  <p className="font-extrabold text-wise-ink">Novo cliente com CNPJ?</p>
                  <p className="text-wise-muted">
                    Cadastre sua instituição ou empresa para iniciar seu evento.
                  </p>
                </div>
              </div>
              <Link
                to="/cadastro"
                className="inline-flex min-h-[40px] shrink-0 items-center justify-center gap-1.5 rounded-full bg-wise-forest px-4 py-2 text-xs font-extrabold text-wise-lime hover:bg-wise-forest-hover transition"
              >
                Criar conta
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            </div>

            <div className="mt-5 border-t border-wise-border pt-4">
              <p className="flex items-start gap-2 text-xs text-wise-muted">
                <ShieldCheck
                  className="h-4 w-4 shrink-0 text-wise-forest mt-0.5"
                  aria-hidden="true"
                />
                <span>
                  Participantes não precisam de login: basta apontar a câmera do
                  celular para o QR Code do cartão.
                </span>
              </p>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
