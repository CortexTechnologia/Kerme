import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  Calendar,
  Check,
  CheckCircle2,
  FileText,
  Lock,
  Mail,
  Phone,
  ShieldCheck,
  User,
} from 'lucide-react';
import { getHomeRouteForRole, useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import KermeLogo from '../components/KermeLogo';
import LegalTermsModal from '../components/LegalTermsModal';

function digitsOnly(val) {
  return String(val || '').replace(/\D/g, '');
}

function formatCnpjMask(raw) {
  const d = digitsOnly(raw).slice(0, 14);
  if (d.length <= 2) return d;
  if (d.length <= 5) return `${d.slice(0, 2)}.${d.slice(2)}`;
  if (d.length <= 8) return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5)}`;
  if (d.length <= 12) return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8)}`;
  return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`;
}

function formatPhoneMask(raw) {
  const d = digitsOnly(raw).slice(0, 11);
  if (d.length <= 2) return d;
  if (d.length <= 6) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
  if (d.length <= 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
}

function isValidCnpjClient(raw) {
  const cnpj = digitsOnly(raw);
  if (cnpj.length !== 14) return false;
  if (/^(\d)\1{13}$/.test(cnpj)) return false;

  const calc = (base, weights) => {
    let sum = 0;
    for (let i = 0; i < weights.length; i += 1) {
      sum += Number(base[i]) * weights[i];
    }
    const mod = sum % 11;
    return mod < 2 ? 0 : 11 - mod;
  };

  const d1 = calc(cnpj.slice(0, 12), [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  const d2 = calc(cnpj.slice(0, 13), [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  return Number(cnpj[12]) === d1 && Number(cnpj[13]) === d2;
}

export default function RegisterPage() {
  const { user, register } = useAuth();
  const navigate = useNavigate();

  const [form, setForm] = useState({
    cnpj: '',
    organizationName: '',
    eventName: '',
    name: '',
    email: '',
    phone: '',
    password: '',
    confirmPassword: '',
  });
  const [cnpjLookup, setCnpjLookup] = useState({
    loading: false,
    verified: false,
    cityUf: '',
    situacao: '',
    warning: '',
  });
  const lastQueriedCnpjRef = useRef('');

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [legalDoc, setLegalDoc] = useState(null);
  const [loadingLegalDoc, setLoadingLegalDoc] = useState(false);
  const [showTermsModal, setShowTermsModal] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoadingLegalDoc(true);
    apiRequest('/api/public/legal/terms/INSTITUTION_TERMS', { auth: false })
      .then((res) => {
        if (!cancelled) setLegalDoc(res.document || null);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingLegalDoc(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const cnpjDigits = useMemo(() => digitsOnly(form.cnpj), [form.cnpj]);
  const cnpjValid = useMemo(() => isValidCnpjClient(cnpjDigits), [cnpjDigits]);

  const passwordChecks = useMemo(() => {
    const p = form.password;
    return {
      minLength: p.length >= 8,
      hasUpper: /[A-Z]/.test(p),
      hasLower: /[a-z]/.test(p),
      hasNumber: /\d/.test(p),
    };
  }, [form.password]);

  const isPasswordStrong =
    passwordChecks.minLength &&
    passwordChecks.hasUpper &&
    passwordChecks.hasLower &&
    passwordChecks.hasNumber;

  // Consulta automática na API CNPJ.ws via backend seguro quando CNPJ de 14 dígitos é válido
  useEffect(() => {
    if (cnpjDigits.length < 14) {
      lastQueriedCnpjRef.current = '';
      setCnpjLookup({ loading: false, verified: false, cityUf: '', situacao: '', warning: '' });
      return;
    }

    if (!cnpjValid) {
      setCnpjLookup({
        loading: false,
        verified: false,
        cityUf: '',
        situacao: '',
        warning: 'CNPJ inválido. Confira os 14 dígitos informados.',
      });
      return;
    }

    if (lastQueriedCnpjRef.current === cnpjDigits) return;
    lastQueriedCnpjRef.current = cnpjDigits;

    let cancelled = false;
    setCnpjLookup({ loading: true, verified: false, cityUf: '', situacao: '', warning: '' });

    apiRequest(`/api/auth/lookup/cnpj/${cnpjDigits}`, { auth: false })
      .then((info) => {
        if (cancelled) return;
        const razao = info.razaoSocial || info.nomeFantasia || '';
        setForm((prev) => ({
          ...prev,
          organizationName: prev.organizationName || razao,
        }));
        const loc = [info.city, info.uf].filter(Boolean).join('/');
        setCnpjLookup({
          loading: false,
          verified: true,
          cityUf: loc,
          situacao: info.situacaoCadastral || '',
          warning: '',
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setCnpjLookup({
          loading: false,
          verified: false,
          cityUf: '',
          situacao: '',
          warning:
            err?.statusCode === 429
              ? 'Limite de 3 consultas/min na API CNPJ.ws atingido. Preencha a Razão Social abaixo normalmente.'
              : 'CNPJ válido matematicamente. Não foi possível consultar o CNPJ.ws agora — preencha a Razão Social abaixo.',
        });
      });

    return () => {
      cancelled = true;
    };
  }, [cnpjDigits, cnpjValid]);

  if (user) {
    return <Navigate to={getHomeRouteForRole(user.role)} replace />;
  }

  const handleSubmit = async (e) => {
    e.preventDefault();
    setErrorMsg('');

    if (!cnpjValid) {
      setErrorMsg('Informe um CNPJ válido de 14 dígitos para cadastrar sua instituição.');
      return;
    }

    if (!isPasswordStrong) {
      setErrorMsg(
        'A senha precisa ter no mínimo 8 caracteres, 1 letra maiúscula, 1 minúscula e 1 número.'
      );
      return;
    }

    if (form.password !== form.confirmPassword) {
      setErrorMsg('A confirmação de senha não confere.');
      return;
    }

    if (!acceptedTerms) {
      setErrorMsg(
        'É obrigatório ler e aceitar os Termos de Uso, Split e Regras de Saque do CNPJ.'
      );
      return;
    }

    setSubmitting(true);
    try {
      const payload = {
        cnpj: form.cnpj.trim(),
        organizationName: form.organizationName.trim(),
        name: form.name.trim(),
        email: form.email.trim(),
        password: form.password,
        acceptedTerms: true,
        ...(legalDoc?.version ? { termsVersion: legalDoc.version } : {}),
        ...(form.phone.trim() ? { phone: form.phone.trim() } : {}),
        ...(form.eventName.trim() ? { eventName: form.eventName.trim() } : {}),
      };

      const createdUser = await register(payload);
      navigate(getHomeRouteForRole(createdUser.role), { replace: true });
    } catch (err) {
      setErrorMsg(err.message || 'Não foi possível concluir o cadastro.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen grid grid-cols-1 lg:grid-cols-12 bg-wise-canvas">
      {/* Painel Esquerdo Editorial Fintech */}
      <aside className="hidden lg:flex lg:col-span-5 flex-col justify-between bg-wise-forest text-white p-12">
        <Link to="/" className="inline-flex items-center gap-3 w-fit">
          <KermeLogo className="h-11 w-11 shrink-0" />
          <span className="text-xl font-extrabold tracking-tight">
            Cortex<span className="text-wise-lime">Kerme</span>
          </span>
        </Link>

        <div className="space-y-6 max-w-sm">
          <div className="inline-flex items-center gap-2 rounded-full bg-wise-forest-soft px-3.5 py-1.5 text-xs font-bold text-wise-lime">
            <Building2 className="h-3.5 w-3.5" aria-hidden="true" />
            Cadastro exclusivo para CNPJ
          </div>

          <h1 className="text-4xl font-extrabold tracking-tight leading-[1.08] text-white">
            Ative sua instituição em{' '}
            <span className="text-wise-lime">menos de 2 minutos.</span>
          </h1>

          <p className="text-sm leading-relaxed text-white/80">
            Ao cadastrar seu CNPJ, criamos automaticamente o ambiente multi-tenant da sua
            instituição com painel da tesouraria, gestão de barracas, caixa físico e gerador de
            cartões QR Code.
          </p>

          <ul className="space-y-2.5 text-xs text-white/85 pt-2">
            <li className="flex items-start gap-2.5">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-wise-lime mt-0.5" aria-hidden="true" />
              <span>Validação automática de CNPJ e isolamento de dados por organização</span>
            </li>
            <li className="flex items-start gap-2.5">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-wise-lime mt-0.5" aria-hidden="true" />
              <span>Primeiro evento criado pronto para cadastrar barracas e operadores</span>
            </li>
            <li className="flex items-start gap-2.5">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-wise-lime mt-0.5" aria-hidden="true" />
              <span>Configure recebimentos Pix (Woovi) e Cartão (Asaas) dentro do painel</span>
            </li>
          </ul>
        </div>

        <div className="border-t border-white/15 pt-6 text-xs text-white/70">
          Tecnologia desenvolvida por{' '}
          <strong className="text-white">Cortex Technologia</strong>
        </div>
      </aside>

      {/* Painel Direito — Formulário de Cadastro */}
      <main className="lg:col-span-7 flex flex-col justify-center px-5 py-8 sm:px-10">
        <div className="mx-auto w-full max-w-lg">
          <div className="flex items-center justify-between mb-6">
            <Link
              to="/"
              className="inline-flex items-center gap-1.5 text-xs font-bold text-wise-forest hover:underline"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              Voltar para a página inicial
            </Link>

            <div className="flex items-center gap-2 lg:hidden">
              <KermeLogo className="h-8 w-8 shrink-0" />
              <span className="text-sm font-extrabold tracking-tight text-wise-ink">
                Cortex<span className="text-wise-forest">Kerme</span>
              </span>
            </div>
          </div>

          <div className="rounded-3xl bg-white p-6 sm:p-8 border border-wise-border">
            <h2 className="text-2xl font-extrabold tracking-tight text-wise-ink">
              Criar conta institucional
            </h2>
            <p className="mt-1.5 text-sm text-wise-muted">
              Cadastro obrigatório com CNPJ para paróquias, associações, ONGs e empresas.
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
              {/* 1. CNPJ obrigatório */}
              <div>
                <label
                  htmlFor="register-cnpj"
                  className="block text-xs font-bold text-wise-ink mb-1.5"
                >
                  CNPJ da instituição / empresa <span className="text-wise-danger">*</span>
                </label>
                <div className="relative">
                  <Building2
                    className="pointer-events-none absolute left-3.5 top-3.5 h-4 w-4 text-wise-muted"
                    aria-hidden="true"
                  />
                  <input
                    id="register-cnpj"
                    type="text"
                    inputMode="numeric"
                    required
                    maxLength={18}
                    value={form.cnpj}
                    onChange={(e) =>
                      setForm({ ...form, cnpj: formatCnpjMask(e.target.value) })
                    }
                    placeholder="00.000.000/0001-00"
                    className="w-full min-h-[48px] rounded-xl border border-wise-border bg-white py-3 pl-10 pr-3.5 text-sm font-mono text-wise-ink placeholder:text-wise-muted/60 focus:border-wise-forest focus:outline-none"
                  />
                </div>

                {cnpjLookup.loading && (
                  <p className="mt-1.5 text-[11px] font-semibold text-wise-muted">
                    Consultando CNPJ via CNPJ.ws...
                  </p>
                )}
                {cnpjLookup.verified && (
                  <p className="mt-1.5 inline-flex items-center gap-1.5 rounded-full bg-wise-lime-soft px-2.5 py-0.5 text-[11px] font-bold text-wise-forest">
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    CNPJ verificado
                    {cnpjLookup.situacao ? ` (${cnpjLookup.situacao})` : ''}
                    {cnpjLookup.cityUf ? ` • ${cnpjLookup.cityUf}` : ''}
                  </p>
                )}
                {cnpjLookup.warning && (
                  <p
                    className={`mt-1.5 text-[11px] font-semibold ${
                      cnpjValid ? 'text-wise-warning' : 'text-wise-danger'
                    }`}
                  >
                    {cnpjLookup.warning}
                  </p>
                )}
              </div>

              {/* 2. Razão Social */}
              <div>
                <label
                  htmlFor="register-org"
                  className="block text-xs font-bold text-wise-ink mb-1.5"
                >
                  Razão Social ou Nome da Instituição <span className="text-wise-danger">*</span>
                </label>
                <input
                  id="register-org"
                  type="text"
                  required
                  minLength={2}
                  maxLength={140}
                  value={form.organizationName}
                  onChange={(e) => setForm({ ...form, organizationName: e.target.value })}
                  placeholder="Ex: Paróquia São José Operário"
                  className="w-full min-h-[48px] rounded-xl border border-wise-border bg-white px-3.5 py-3 text-sm text-wise-ink placeholder:text-wise-muted/60 focus:border-wise-forest focus:outline-none"
                />
              </div>

              {/* 3. Nome do Primeiro Evento (opcional) */}
              <div>
                <label
                  htmlFor="register-event"
                  className="block text-xs font-bold text-wise-ink mb-1.5"
                >
                  Nome do primeiro evento{' '}
                  <span className="font-normal text-wise-muted">(opcional)</span>
                </label>
                <div className="relative">
                  <Calendar
                    className="pointer-events-none absolute left-3.5 top-3.5 h-4 w-4 text-wise-muted"
                    aria-hidden="true"
                  />
                  <input
                    id="register-event"
                    type="text"
                    maxLength={140}
                    value={form.eventName}
                    onChange={(e) => setForm({ ...form, eventName: e.target.value })}
                    placeholder="Ex: Quermesse Beneficente 2026"
                    className="w-full min-h-[48px] rounded-xl border border-wise-border bg-white py-3 pl-10 pr-3.5 text-sm text-wise-ink placeholder:text-wise-muted/60 focus:border-wise-forest focus:outline-none"
                  />
                </div>
              </div>

              {/* 4. Responsável & Telefone */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label
                    htmlFor="register-name"
                    className="block text-xs font-bold text-wise-ink mb-1.5"
                  >
                    Nome do responsável <span className="text-wise-danger">*</span>
                  </label>
                  <div className="relative">
                    <User
                      className="pointer-events-none absolute left-3.5 top-3.5 h-4 w-4 text-wise-muted"
                      aria-hidden="true"
                    />
                    <input
                      id="register-name"
                      type="text"
                      required
                      minLength={2}
                      maxLength={120}
                      autoComplete="name"
                      value={form.name}
                      onChange={(e) => setForm({ ...form, name: e.target.value })}
                      placeholder="Pe. João / Maria Silva"
                      className="w-full min-h-[48px] rounded-xl border border-wise-border bg-white py-3 pl-10 pr-3.5 text-sm text-wise-ink placeholder:text-wise-muted/60 focus:border-wise-forest focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="register-phone"
                    className="block text-xs font-bold text-wise-ink mb-1.5"
                  >
                    WhatsApp / Telefone{' '}
                    <span className="font-normal text-wise-muted">(opcional)</span>
                  </label>
                  <div className="relative">
                    <Phone
                      className="pointer-events-none absolute left-3.5 top-3.5 h-4 w-4 text-wise-muted"
                      aria-hidden="true"
                    />
                    <input
                      id="register-phone"
                      type="tel"
                      inputMode="tel"
                      maxLength={16}
                      autoComplete="tel"
                      value={form.phone}
                      onChange={(e) =>
                        setForm({ ...form, phone: formatPhoneMask(e.target.value) })
                      }
                      placeholder="(11) 99999-9999"
                      className="w-full min-h-[48px] rounded-xl border border-wise-border bg-white py-3 pl-10 pr-3.5 text-sm text-wise-ink placeholder:text-wise-muted/60 focus:border-wise-forest focus:outline-none"
                    />
                  </div>
                </div>
              </div>

              {/* 5. E-mail */}
              <div>
                <label
                  htmlFor="register-email"
                  className="block text-xs font-bold text-wise-ink mb-1.5"
                >
                  E-mail de acesso <span className="text-wise-danger">*</span>
                </label>
                <div className="relative">
                  <Mail
                    className="pointer-events-none absolute left-3.5 top-3.5 h-4 w-4 text-wise-muted"
                    aria-hidden="true"
                  />
                  <input
                    id="register-email"
                    type="email"
                    required
                    maxLength={160}
                    autoComplete="email"
                    value={form.email}
                    onChange={(e) => setForm({ ...form, email: e.target.value })}
                    placeholder="tesouraria@paroquia.org.br"
                    className="w-full min-h-[48px] rounded-xl border border-wise-border bg-white py-3 pl-10 pr-3.5 text-sm text-wise-ink placeholder:text-wise-muted/60 focus:border-wise-forest focus:outline-none"
                  />
                </div>
              </div>

              {/* 6. Senha & Confirmação */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label
                    htmlFor="register-password"
                    className="block text-xs font-bold text-wise-ink mb-1.5"
                  >
                    Senha <span className="text-wise-danger">*</span>
                  </label>
                  <div className="relative">
                    <Lock
                      className="pointer-events-none absolute left-3.5 top-3.5 h-4 w-4 text-wise-muted"
                      aria-hidden="true"
                    />
                    <input
                      id="register-password"
                      type="password"
                      required
                      minLength={8}
                      maxLength={100}
                      autoComplete="new-password"
                      value={form.password}
                      onChange={(e) => setForm({ ...form, password: e.target.value })}
                      placeholder="Mínimo 8 caracteres"
                      className="w-full min-h-[48px] rounded-xl border border-wise-border bg-white py-3 pl-10 pr-3.5 text-sm text-wise-ink placeholder:text-wise-muted/60 focus:border-wise-forest focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="register-confirm-password"
                    className="block text-xs font-bold text-wise-ink mb-1.5"
                  >
                    Confirmar senha <span className="text-wise-danger">*</span>
                  </label>
                  <div className="relative">
                    <Lock
                      className="pointer-events-none absolute left-3.5 top-3.5 h-4 w-4 text-wise-muted"
                      aria-hidden="true"
                    />
                    <input
                      id="register-confirm-password"
                      type="password"
                      required
                      minLength={8}
                      maxLength={100}
                      autoComplete="new-password"
                      value={form.confirmPassword}
                      onChange={(e) => setForm({ ...form, confirmPassword: e.target.value })}
                      placeholder="Repita a senha"
                      className="w-full min-h-[48px] rounded-xl border border-wise-border bg-white py-3 pl-10 pr-3.5 text-sm text-wise-ink placeholder:text-wise-muted/60 focus:border-wise-forest focus:outline-none"
                    />
                  </div>
                </div>
              </div>

              {/* Requisitos de senha forte */}
              <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-wise-canvas border border-wise-border p-3 text-[11px] font-semibold">
                {[
                  { ok: passwordChecks.minLength, label: 'Mínimo 8 caracteres' },
                  { ok: passwordChecks.hasUpper, label: '1 letra maiúscula' },
                  { ok: passwordChecks.hasLower, label: '1 letra minúscula' },
                  { ok: passwordChecks.hasNumber, label: '1 número' },
                ].map((rule) => (
                  <span
                    key={rule.label}
                    className={`inline-flex items-center gap-1.5 ${
                      rule.ok ? 'text-wise-forest' : 'text-wise-muted'
                    }`}
                  >
                    <Check
                      className={`h-3.5 w-3.5 ${rule.ok ? 'opacity-100' : 'opacity-30'}`}
                      aria-hidden="true"
                    />
                    {rule.label}
                  </span>
                ))}
              </div>

              {/* Termo de Aceite Jurídico Obrigatório (Split, Saque CNPJ, KYC e Responsabilidade Fiscal) */}
              <div className="rounded-2xl bg-wise-canvas border border-wise-border p-4 space-y-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-extrabold text-wise-forest">
                    <FileText className="h-4 w-4 shrink-0" aria-hidden="true" />
                    Termos de Uso, Split e Saque (CNPJ)
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowTermsModal(true)}
                    className="text-[11px] font-extrabold text-wise-forest underline hover:opacity-80"
                  >
                    Ler termos completos
                  </button>
                </div>

                <ul className="space-y-1 text-[11px] text-wise-muted leading-relaxed">
                  <li>
                    • <strong className="text-wise-ink">Pix (Woovi):</strong> liquidação D+0 com
                    Split direto para a Chave Pix do CNPJ.
                  </li>
                  <li>
                    • <strong className="text-wise-ink">Cartão (Asaas):</strong> subconta vinculada
                    ao CNPJ com saque liberado após aprovação cadastral (KYC/Banco Central).
                  </li>
                  <li>
                    • <strong className="text-wise-ink">Registro legal:</strong> aceite gravado em
                    banco com data/hora, IP e hash SHA-256.
                  </li>
                </ul>

                <label
                  htmlFor="register-accept-terms"
                  className="flex items-start gap-2.5 cursor-pointer pt-1"
                >
                  <input
                    id="register-accept-terms"
                    type="checkbox"
                    checked={acceptedTerms}
                    onChange={(e) => setAcceptedTerms(e.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0 rounded border-wise-border accent-wise-forest"
                  />
                  <span className="text-[11px] font-semibold text-wise-ink leading-snug">
                    Declaro que li e concordo com os{' '}
                    <button
                      type="button"
                      onClick={() => setShowTermsModal(true)}
                      className="font-extrabold text-wise-forest underline"
                    >
                      Termos de Uso, Política de Split, Saque do CNPJ e Responsabilidade Fiscal
                    </button>
                    {legalDoc?.version ? ` (v${legalDoc.version})` : ''}.
                  </span>
                </label>
              </div>

              <button
                type="submit"
                disabled={submitting || !cnpjValid || !acceptedTerms}
                className="mt-2 w-full min-h-[52px] inline-flex items-center justify-center gap-2 rounded-full bg-wise-lime px-6 py-3.5 text-sm font-extrabold text-wise-forest hover:bg-wise-lime-hover disabled:opacity-50 transition"
              >
                {submitting ? 'Criando ambiente seguro...' : 'Criar conta com CNPJ'}
                {!submitting && <ArrowRight className="h-4 w-4" aria-hidden="true" />}
              </button>
            </form>

            <LegalTermsModal
              open={showTermsModal}
              document={legalDoc}
              loading={loadingLegalDoc}
              onClose={() => setShowTermsModal(false)}
              onAccept={() => setAcceptedTerms(true)}
            />

            <div className="mt-6 border-t border-wise-border pt-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs">
              <span className="text-wise-muted">Já possui uma conta no CortexKerme?</span>
              <Link
                to="/login"
                className="font-extrabold text-wise-forest hover:underline inline-flex items-center gap-1"
              >
                Fazer login
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            </div>

            <p className="mt-4 flex items-start gap-2 text-[11px] text-wise-muted">
              <ShieldCheck
                className="h-4 w-4 shrink-0 text-wise-forest mt-0.5"
                aria-hidden="true"
              />
              <span>
                Seus dados são protegidos com criptografia bcrypt e isolamento multi-tenant.
                O cadastro de novos clientes exige CNPJ ativo.
              </span>
            </p>
          </div>
        </div>
      </main>
    </div>
  );
}
