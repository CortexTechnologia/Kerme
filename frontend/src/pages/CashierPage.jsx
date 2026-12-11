import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeftRight,
  Banknote,
  Camera,
  CheckCircle2,
  CreditCard,
  Landmark,
  Lock,
  RotateCcw,
  Search,
  ShieldAlert,
  Wallet,
} from 'lucide-react';
import AppHeader from '../components/AppHeader';
import QrScannerModal from '../components/QrScannerModal';
import { apiRequest } from '../lib/api';
import {
  playErrorFeedback,
  playSuccessFeedback,
  unlockAudioFeedback,
} from '../lib/feedback';
import {
  formatBRL,
  formatDateTime,
  generateUUID,
  parseBRLToCents,
  TX_TYPE_META,
} from '../lib/format';

const QUICK_RECHARGE_CENTS = [1000, 2000, 5000, 10000];

export default function CashierPage() {
  const [context, setContext] = useState(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState('recharge');
  const [errorMsg, setErrorMsg] = useState('');
  const [successBanner, setSuccessBanner] = useState(null);

  const [openingFloatStr, setOpeningFloatStr] = useState('100,00');
  const [openingSubmitting, setOpeningSubmitting] = useState(false);

  const [scannerTarget, setScannerTarget] = useState(null);

  const [recCardInput, setRecCardInput] = useState('');
  const [recHolderName, setRecHolderName] = useState('');
  const [recAmountStr, setRecAmountStr] = useState('20,00');
  const [recMethod, setRecMethod] = useState('CASH');
  const [recIdempotencyKey, setRecIdempotencyKey] = useState(() => generateUUID());
  const [recSubmitting, setRecSubmitting] = useState(false);

  const [lookupQuery, setLookupQuery] = useState('');
  const [lookedUpCard, setLookedUpCard] = useState(null);
  const [refundAmountStr, setRefundAmountStr] = useState('');
  const [refundIdempotencyKey, setRefundIdempotencyKey] = useState(() =>
    generateUUID()
  );
  const [refundSubmitting, setRefundSubmitting] = useState(false);

  const [lostSearchQuery, setLostSearchQuery] = useState('');
  const [lostCandidates, setLostCandidates] = useState([]);
  const [selectedSourceCard, setSelectedSourceCard] = useState(null);
  const [targetCardInput, setTargetCardInput] = useState('');
  const [transferIdempotencyKey, setTransferIdempotencyKey] = useState(() =>
    generateUUID()
  );
  const [transferSubmitting, setTransferSubmitting] = useState(false);

  const [countedCashStr, setCountedCashStr] = useState('');
  const [closeNotes, setCloseNotes] = useState('');
  const [closingSubmitting, setClosingSubmitting] = useState(false);

  const loadContext = useCallback(async () => {
    try {
      const res = await apiRequest('/api/cashier/context');
      setContext(res);
      if (res.openSession) {
        setCountedCashStr(
          (res.openSession.metrics.expectedCashInDrawerCents / 100)
            .toFixed(2)
            .replace('.', ',')
        );
      }
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadContext();
  }, [loadContext]);

  const handleOpenShift = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    setOpeningSubmitting(true);
    try {
      const openingFloatCents = parseBRLToCents(openingFloatStr);
      await apiRequest('/api/cashier/sessions/open', {
        method: 'POST',
        body: { openingFloatCents },
      });
      await loadContext();
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setOpeningSubmitting(false);
    }
  };

  const handleRecharge = async (e) => {
    e.preventDefault();
    if (!context?.openSession) return;
    setErrorMsg('');
    setSuccessBanner(null);

    const amountCents = parseBRLToCents(recAmountStr);
    if (amountCents < 100) {
      setErrorMsg('O valor mínimo de recarga no caixa é R$ 1,00.');
      return;
    }

    setRecSubmitting(true);
    try {
      const res = await apiRequest('/api/cashier/recharge', {
        method: 'POST',
        body: {
          cashierSessionId: context.openSession.session.id,
          cardIdentifier: recCardInput.trim(),
          amountCents,
          method: recMethod,
          holderName: recHolderName.trim() || undefined,
          idempotencyKey: recIdempotencyKey,
        },
      });

      playSuccessFeedback();
      setSuccessBanner({
        title: `Recarga de ${formatBRL(amountCents)} confirmada`,
        subtitle: `Cartão ${res.card.shortCode} • Novo saldo: ${formatBRL(
          res.card.balanceCents
        )}`,
      });
      setRecCardInput('');
      setRecHolderName('');
      setRecIdempotencyKey(generateUUID());
      await loadContext();
    } catch (err) {
      playErrorFeedback();
      setErrorMsg(err.message);
    } finally {
      setRecSubmitting(false);
    }
  };

  const handleLookupCard = async (explicitQuery) => {
    const q = (explicitQuery ?? lookupQuery).trim();
    if (!q) return;
    setErrorMsg('');
    try {
      const res = await apiRequest(
        `/api/cashier/cards/lookup?q=${encodeURIComponent(q)}`
      );
      const card = res.exactMatch || res.cards?.[0] || null;
      setLookedUpCard(card);
      if (card) {
        setRefundAmountStr(
          (card.balanceCents / 100).toFixed(2).replace('.', ',')
        );
        setRefundIdempotencyKey(generateUUID());
      }
    } catch (err) {
      setLookedUpCard(null);
      setErrorMsg(err.message);
    }
  };

  const handleRefund = async (e) => {
    e.preventDefault();
    if (!context?.openSession || !lookedUpCard) return;
    setErrorMsg('');
    setSuccessBanner(null);

    const amountCents = parseBRLToCents(refundAmountStr);
    if (amountCents <= 0) {
      setErrorMsg('Informe um valor válido para reembolso.');
      return;
    }

    setRefundSubmitting(true);
    try {
      const res = await apiRequest('/api/cashier/refund', {
        method: 'POST',
        body: {
          cashierSessionId: context.openSession.session.id,
          cardIdentifier: lookedUpCard.publicToken,
          amountCents,
          idempotencyKey: refundIdempotencyKey,
        },
      });

      playSuccessFeedback();
      setSuccessBanner({
        title: `Reembolso de ${formatBRL(amountCents)} registrado`,
        subtitle: `Cartão ${res.card.shortCode} • Saldo restante: ${formatBRL(
          res.card.balanceCents
        )}`,
      });
      setRefundIdempotencyKey(generateUUID());
      await handleLookupCard(res.card.publicToken);
      await loadContext();
    } catch (err) {
      playErrorFeedback();
      setErrorMsg(err.message);
    } finally {
      setRefundSubmitting(false);
    }
  };

  const handleSearchLostCards = async (e) => {
    if (e) e.preventDefault();
    if (!lostSearchQuery.trim()) return;
    setErrorMsg('');
    try {
      const res = await apiRequest(
        `/api/cashier/cards/lookup?q=${encodeURIComponent(
          lostSearchQuery.trim()
        )}`
      );
      setLostCandidates(res.cards || []);
      if (res.cards?.length === 1) {
        setSelectedSourceCard(res.cards[0]);
      }
    } catch (err) {
      setLostCandidates([]);
      setErrorMsg(err.message);
    }
  };

  const handleTransferLostCard = async (e) => {
    e.preventDefault();
    if (!context?.openSession || !selectedSourceCard) return;
    setErrorMsg('');
    setSuccessBanner(null);
    setTransferSubmitting(true);

    try {
      const res = await apiRequest('/api/cashier/transfer', {
        method: 'POST',
        body: {
          cashierSessionId: context.openSession.session.id,
          sourceCardIdentifier: selectedSourceCard.shortCode,
          targetCardIdentifier: targetCardInput.trim(),
          idempotencyKey: transferIdempotencyKey,
        },
      });

      playSuccessFeedback();
      setSuccessBanner({
        title: 'Cartão antigo bloqueado e saldo transferido',
        subtitle: `${res.sourceCard.shortCode} (BLOQUEADO) → ${
          res.targetCard.shortCode
        } • Valor: ${formatBRL(res.transferredCents)}`,
      });
      setSelectedSourceCard(null);
      setLostCandidates([]);
      setLostSearchQuery('');
      setTargetCardInput('');
      setTransferIdempotencyKey(generateUUID());
      await loadContext();
    } catch (err) {
      playErrorFeedback();
      setErrorMsg(err.message);
    } finally {
      setTransferSubmitting(false);
    }
  };

  const handleCloseShift = async (e) => {
    e.preventDefault();
    if (!context?.openSession) return;
    setErrorMsg('');
    setClosingSubmitting(true);
    try {
      const countedCashCents = parseBRLToCents(countedCashStr);
      const closed = await apiRequest(
        `/api/cashier/sessions/${context.openSession.session.id}/close`,
        {
          method: 'POST',
          body: {
            countedCashCents,
            notes: closeNotes.trim() || undefined,
          },
        }
      );
      playSuccessFeedback();
      setSuccessBanner({
        title: 'Turno de caixa encerrado',
        subtitle: `Esperado na gaveta: ${formatBRL(
          closed.metrics.expectedCashInDrawerCents
        )} • Conferido: ${formatBRL(countedCashCents)}`,
      });
      setCloseNotes('');
      await loadContext();
    } catch (err) {
      playErrorFeedback();
      setErrorMsg(err.message);
    } finally {
      setClosingSubmitting(false);
    }
  };

  const handleQrScanned = (qrValue) => {
    const target = scannerTarget;
    setScannerTarget(null);

    if (target === 'recharge') {
      setRecCardInput(qrValue);
    } else if (target === 'lookup') {
      setLookupQuery(qrValue);
      handleLookupCard(qrValue);
    } else if (target === 'transferTarget') {
      setTargetCardInput(qrValue);
    }
  };

  const openSession = context?.openSession;
  const metrics = openSession?.metrics;

  const countedPreviewCents = parseBRLToCents(countedCashStr);
  const liveDiffCents = metrics
    ? countedPreviewCents - metrics.expectedCashInDrawerCents
    : 0;

  return (
    <div className="min-h-screen bg-wise-canvas pb-12">
      <AppHeader
        subtitle={
          context?.event
            ? `${context.event.name} — Caixa Físico`
            : 'Operação de Caixa Físico'
        }
      />

      <main className="mx-auto max-w-3xl px-4 py-5 space-y-4">
        {loading ? (
          <div className="p-12 text-center text-sm text-wise-muted">
            Carregando terminal de caixa...
          </div>
        ) : (
          <>
            {errorMsg && (
              <div
                role="alert"
                className="rounded-xl bg-wise-danger-soft border border-wise-danger/30 px-4 py-3 text-xs font-bold text-wise-danger"
              >
                {errorMsg}
              </div>
            )}

            {successBanner && (
              <div
                role="status"
                className="rounded-2xl bg-wise-lime border border-wise-forest/20 text-wise-forest p-4 flex items-start justify-between gap-3"
              >
                <div className="flex items-start gap-2.5">
                  <CheckCircle2
                    className="h-5 w-5 shrink-0 mt-0.5"
                    aria-hidden="true"
                  />
                  <div>
                    <p className="text-sm font-extrabold">{successBanner.title}</p>
                    <p className="text-xs font-medium text-wise-forest/85 mt-0.5 tabular-money">
                      {successBanner.subtitle}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setSuccessBanner(null)}
                  className="text-xs font-extrabold underline"
                >
                  OK
                </button>
              </div>
            )}

            {!openSession ? (
              <div className="rounded-3xl bg-white p-6 sm:p-8 border border-wise-border">
                <div className="flex items-center gap-3 mb-3">
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-wise-forest text-wise-lime">
                    <Wallet className="h-6 w-6" aria-hidden="true" />
                  </div>
                  <div>
                    <h1 className="text-lg font-extrabold text-wise-ink">
                      Abrir Turno de Caixa
                    </h1>
                    <p className="text-xs text-wise-muted">
                      {context?.event?.name} • Informe o fundo de troco inicial na gaveta
                    </p>
                  </div>
                </div>

                <form onSubmit={handleOpenShift} className="mt-5 space-y-4">
                  <div>
                    <label
                      htmlFor="opening-float"
                      className="block text-xs font-bold text-wise-ink mb-1.5"
                    >
                      Fundo de Troco Inicial em Dinheiro (R$)
                    </label>
                    <input
                      id="opening-float"
                      type="text"
                      required
                      value={openingFloatStr}
                      onChange={(e) => setOpeningFloatStr(e.target.value)}
                      placeholder="100,00"
                      className="w-full min-h-[52px] rounded-xl border border-wise-border px-4 py-3 text-xl font-extrabold text-wise-ink tabular-money"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={
                      openingSubmitting || context?.event?.status !== 'ACTIVE'
                    }
                    className="w-full min-h-[52px] rounded-full bg-wise-lime py-3.5 text-sm font-extrabold text-wise-forest hover:bg-wise-lime-hover disabled:opacity-50 transition"
                  >
                    {context?.event?.status !== 'ACTIVE'
                      ? 'Evento Encerrado ou Inativo'
                      : openingSubmitting
                        ? 'Abrindo Turno...'
                        : 'Iniciar Turno de Caixa'}
                  </button>
                </form>
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-wise-forest text-white px-4 py-3.5 text-xs">
                  <div className="flex items-center gap-2">
                    <span
                      className="h-2.5 w-2.5 rounded-full bg-wise-lime"
                      aria-hidden="true"
                    />
                    <span className="font-extrabold">Turno Aberto</span>
                    <span className="text-white/75">
                      desde {formatDateTime(openSession.session.openedAt)}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-4 tabular-money">
                    <span>
                      Gaveta:{' '}
                      <strong className="text-wise-lime">
                        {formatBRL(metrics.expectedCashInDrawerCents)}
                      </strong>
                    </span>
                    <span>
                      POS:{' '}
                      <strong className="text-white">
                        {formatBRL(metrics.expectedPosTotalCents)}
                      </strong>
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {[
                    { id: 'recharge', label: 'Recarga', icon: Banknote },
                    {
                      id: 'refund',
                      label: 'Consulta / Reembolso',
                      icon: RotateCcw,
                    },
                    {
                      id: 'lost',
                      label: 'Cartão Perdido',
                      icon: ArrowLeftRight,
                    },
                    { id: 'close', label: 'Fechar Turno', icon: Lock },
                  ].map((tab) => {
                    const Icon = tab.icon;
                    const active = activeTab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => {
                          setActiveTab(tab.id);
                          setErrorMsg('');
                        }}
                        className={`min-h-[46px] flex items-center justify-center gap-1.5 rounded-full px-3 py-2 text-xs font-extrabold transition ${
                          active
                            ? 'bg-wise-forest text-wise-lime'
                            : 'bg-white text-wise-ink border border-wise-border hover:border-wise-forest/50'
                        }`}
                      >
                        <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>{tab.label}</span>
                      </button>
                    );
                  })}
                </div>

                {/* ABA 1: RECARGA PRESENCIAL */}
                {activeTab === 'recharge' && (
                  <form
                    onSubmit={handleRecharge}
                    className="rounded-2xl bg-white p-5 sm:p-6 border border-wise-border space-y-5"
                  >
                    <div>
                      <label className="block text-xs font-extrabold text-wise-ink mb-2">
                        1. Identificar Cartão (QR Code ou Código Curto)
                      </label>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            unlockAudioFeedback();
                            setScannerTarget('recharge');
                          }}
                          className="min-h-[50px] inline-flex shrink-0 items-center gap-2 rounded-xl bg-wise-forest px-4 py-3 text-xs font-extrabold text-wise-lime hover:bg-wise-forest-hover transition"
                        >
                          <Camera className="h-4 w-4" aria-hidden="true" />
                          Ler QR
                        </button>
                        <input
                          type="text"
                          required
                          value={recCardInput}
                          onChange={(e) => {
                            setRecCardInput(e.target.value);
                            setRecIdempotencyKey(generateUUID());
                          }}
                          placeholder="Ex: KRM-1001"
                          className="w-full min-h-[50px] rounded-xl border border-wise-border px-3.5 py-3 text-sm font-mono font-bold uppercase text-wise-ink"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-extrabold text-wise-ink mb-2">
                        2. Valor da Recarga
                      </label>
                      <div className="grid grid-cols-4 gap-2 mb-2.5">
                        {QUICK_RECHARGE_CENTS.map((cents) => {
                          const str = (cents / 100).toFixed(2).replace('.', ',');
                          const selected = parseBRLToCents(recAmountStr) === cents;
                          return (
                            <button
                              key={cents}
                              type="button"
                              onClick={() => {
                                setRecAmountStr(str);
                                setRecIdempotencyKey(generateUUID());
                              }}
                              className={`min-h-[46px] rounded-xl text-xs font-extrabold border tabular-money transition ${
                                selected
                                  ? 'bg-wise-forest text-wise-lime border-wise-forest'
                                  : 'bg-wise-canvas text-wise-ink border-wise-border hover:border-wise-forest/40'
                              }`}
                            >
                              R$ {cents / 100}
                            </button>
                          );
                        })}
                      </div>
                      <input
                        type="text"
                        required
                        value={recAmountStr}
                        onChange={(e) => {
                          setRecAmountStr(e.target.value);
                          setRecIdempotencyKey(generateUUID());
                        }}
                        placeholder="Outro valor (ex: 35,00)"
                        className="w-full min-h-[52px] rounded-xl border border-wise-border px-4 py-3 text-xl font-extrabold text-wise-ink tabular-money"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-extrabold text-wise-ink mb-2">
                        3. Meio Recebido no Caixa
                      </label>
                      <div className="grid grid-cols-3 gap-2">
                        {[
                          { id: 'CASH', label: 'Dinheiro', icon: Banknote },
                          { id: 'POS_DEBIT', label: 'Débito', icon: CreditCard },
                          { id: 'POS_CREDIT', label: 'Crédito', icon: Landmark },
                        ].map((m) => {
                          const Icon = m.icon;
                          const selected = recMethod === m.id;
                          return (
                            <button
                              key={m.id}
                              type="button"
                              onClick={() => {
                                setRecMethod(m.id);
                                setRecIdempotencyKey(generateUUID());
                              }}
                              className={`min-h-[48px] inline-flex items-center justify-center gap-1.5 rounded-xl text-xs font-extrabold border transition ${
                                selected
                                  ? 'bg-wise-lime-soft text-wise-forest border-wise-forest'
                                  : 'bg-white text-wise-muted border-wise-border hover:text-wise-ink'
                              }`}
                            >
                              <Icon className="h-4 w-4" aria-hidden="true" />
                              {m.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-wise-muted mb-1.5">
                        Nome do Portador (opcional — facilita recuperação em caso de perda)
                      </label>
                      <input
                        type="text"
                        value={recHolderName}
                        onChange={(e) => setRecHolderName(e.target.value)}
                        placeholder="Ex: Carlos Silva"
                        className="w-full min-h-[46px] rounded-xl border border-wise-border px-3.5 py-2.5 text-sm"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={recSubmitting || !recCardInput.trim()}
                      className="w-full min-h-[56px] rounded-full bg-wise-lime py-4 text-sm font-extrabold uppercase tracking-wide text-wise-forest hover:bg-wise-lime-hover disabled:bg-wise-border disabled:text-wise-muted tabular-money transition"
                    >
                      {recSubmitting
                        ? 'Creditando Cartão...'
                        : `Confirmar Recarga (${formatBRL(
                            parseBRLToCents(recAmountStr)
                          )})`}
                    </button>
                  </form>
                )}

                {/* ABA 2: CONSULTA & REEMBOLSO */}
                {activeTab === 'refund' && (
                  <div className="space-y-4">
                    <div className="rounded-2xl bg-white p-5 border border-wise-border">
                      <label className="block text-xs font-extrabold text-wise-ink mb-2">
                        Consultar Cartão para Extrato ou Reembolso
                      </label>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            unlockAudioFeedback();
                            setScannerTarget('lookup');
                          }}
                          className="min-h-[48px] inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-wise-forest px-3.5 py-2.5 text-xs font-extrabold text-wise-lime"
                        >
                          <Camera className="h-4 w-4" aria-hidden="true" />
                          QR
                        </button>
                        <input
                          type="text"
                          value={lookupQuery}
                          onChange={(e) => setLookupQuery(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              handleLookupCard();
                            }
                          }}
                          placeholder="Código curto (KRM-1001) ou nome"
                          className="w-full min-h-[48px] rounded-xl border border-wise-border px-3.5 py-2.5 text-sm"
                        />
                        <button
                          type="button"
                          onClick={() => handleLookupCard()}
                          className="min-h-[48px] inline-flex items-center gap-1.5 rounded-full bg-wise-lime px-5 py-2.5 text-xs font-extrabold text-wise-forest hover:bg-wise-lime-hover"
                        >
                          <Search className="h-4 w-4" aria-hidden="true" />
                          Buscar
                        </button>
                      </div>
                    </div>

                    {lookedUpCard && (
                      <div className="rounded-2xl bg-white p-5 border border-wise-border space-y-4">
                        <div className="flex items-center justify-between border-b border-wise-border pb-3">
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-base font-extrabold text-wise-ink">
                                {lookedUpCard.shortCode}
                              </span>
                              <span
                                className={`rounded-full px-2.5 py-0.5 text-[10px] font-extrabold ${
                                  lookedUpCard.status === 'ACTIVE'
                                    ? 'bg-wise-lime-soft text-wise-forest'
                                    : 'bg-wise-danger-soft text-wise-danger'
                                }`}
                              >
                                {lookedUpCard.status}
                              </span>
                            </div>
                            <p className="text-xs text-wise-muted">
                              Portador: {lookedUpCard.holderName || 'Não informado'}
                            </p>
                          </div>
                          <div className="text-right">
                            <span className="text-[11px] font-medium text-wise-muted">
                              Saldo Atual
                            </span>
                            <p className="text-2xl font-extrabold text-wise-forest tabular-money">
                              {formatBRL(lookedUpCard.balanceCents)}
                            </p>
                          </div>
                        </div>

                        {!context?.event?.allowRefunds ? (
                          <div className="rounded-xl bg-wise-warning-soft border border-wise-warning/30 p-3 text-xs font-medium text-wise-warning">
                            Este evento não permite reembolsos (saldos residuais
                            convertidos em doação).
                          </div>
                        ) : (
                          lookedUpCard.status === 'ACTIVE' &&
                          lookedUpCard.balanceCents > 0 && (
                            <form
                              onSubmit={handleRefund}
                              className="rounded-xl bg-wise-canvas p-4 border border-wise-border space-y-3"
                            >
                              <h4 className="text-xs font-extrabold text-wise-ink">
                                Devolver Saldo (Reembolso em Dinheiro)
                              </h4>
                              <div className="flex gap-2">
                                <input
                                  type="text"
                                  required
                                  value={refundAmountStr}
                                  onChange={(e) => {
                                    setRefundAmountStr(e.target.value);
                                    setRefundIdempotencyKey(generateUUID());
                                  }}
                                  className="w-full min-h-[46px] rounded-xl border border-wise-border bg-white px-3.5 py-2 text-sm font-extrabold tabular-money"
                                />
                                <button
                                  type="submit"
                                  disabled={refundSubmitting}
                                  className="shrink-0 min-h-[46px] rounded-full bg-wise-danger px-5 py-2 text-xs font-extrabold text-white hover:opacity-90 disabled:opacity-50"
                                >
                                  {refundSubmitting
                                    ? 'Processando...'
                                    : 'Confirmar Reembolso'}
                                </button>
                              </div>
                            </form>
                          )
                        )}

                        <div>
                          <h4 className="text-xs font-extrabold text-wise-ink mb-2">
                            Últimas Movimentações
                          </h4>
                          <div className="divide-y divide-wise-border/70 max-h-56 overflow-y-auto text-xs">
                            {lookedUpCard.transactions?.map((tx) => {
                              const meta = TX_TYPE_META[tx.type] || {
                                label: tx.type,
                                sign: '',
                              };
                              return (
                                <div
                                  key={tx.id}
                                  className="flex items-center justify-between py-2.5"
                                >
                                  <div>
                                    <span className="font-bold text-wise-ink">
                                      {meta.label}
                                      {tx.stall?.name ? ` (${tx.stall.name})` : ''}
                                    </span>
                                    <p className="text-[11px] text-wise-muted">
                                      {formatDateTime(tx.createdAt)}
                                    </p>
                                  </div>
                                  <span
                                    className={`font-extrabold tabular-money ${
                                      meta.amountClass || 'text-wise-ink'
                                    }`}
                                  >
                                    {meta.sign} {formatBRL(tx.amountCents)}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* ABA 3: CARTÃO PERDIDO */}
                {activeTab === 'lost' && (
                  <div className="rounded-2xl bg-white p-5 border border-wise-border space-y-4">
                    <div className="flex items-center gap-2 text-wise-forest">
                      <ShieldAlert className="h-5 w-5" aria-hidden="true" />
                      <h3 className="text-sm font-extrabold text-wise-ink">
                        Bloqueio de Cartão Perdido e Transferência de Saldo
                      </h3>
                    </div>

                    <form onSubmit={handleSearchLostCards} className="flex gap-2">
                      <input
                        type="text"
                        value={lostSearchQuery}
                        onChange={(e) => setLostSearchQuery(e.target.value)}
                        placeholder="Buscar por código (KRM-...) ou nome do portador"
                        className="w-full min-h-[48px] rounded-xl border border-wise-border px-3.5 py-2.5 text-sm"
                      />
                      <button
                        type="submit"
                        className="shrink-0 min-h-[48px] rounded-full bg-wise-forest px-5 py-2.5 text-xs font-extrabold text-wise-lime"
                      >
                        Localizar
                      </button>
                    </form>

                    {lostCandidates.length > 0 && (
                      <div className="space-y-2">
                        <p className="text-xs font-bold text-wise-muted">
                          Selecione o cartão perdido a bloquear:
                        </p>
                        {lostCandidates.map((c) => (
                          <button
                            key={c.id}
                            type="button"
                            disabled={c.status !== 'ACTIVE'}
                            onClick={() => {
                              setSelectedSourceCard(c);
                              setTransferIdempotencyKey(generateUUID());
                            }}
                            className={`w-full min-h-[48px] flex items-center justify-between rounded-xl border px-4 py-3 text-left text-xs transition ${
                              selectedSourceCard?.id === c.id
                                ? 'border-wise-forest bg-wise-lime-soft'
                                : 'border-wise-border hover:bg-wise-canvas'
                            } disabled:opacity-50`}
                          >
                            <div>
                              <span className="font-mono font-extrabold text-wise-ink">
                                {c.shortCode}
                              </span>{' '}
                              <span className="text-wise-muted">
                                • {c.holderName || 'Sem nome'}
                              </span>
                            </div>
                            <div className="font-extrabold tabular-money text-wise-forest">
                              {formatBRL(c.balanceCents)} ({c.status})
                            </div>
                          </button>
                        ))}
                      </div>
                    )}

                    {selectedSourceCard && (
                      <form
                        onSubmit={handleTransferLostCard}
                        className="rounded-xl bg-wise-canvas border border-wise-border p-4 space-y-3"
                      >
                        <p className="text-xs text-wise-ink">
                          Cartão a bloquear:{' '}
                          <strong className="font-mono">
                            {selectedSourceCard.shortCode}
                          </strong>{' '}
                          (Saldo:{' '}
                          <strong className="tabular-money">
                            {formatBRL(selectedSourceCard.balanceCents)}
                          </strong>
                          )
                        </p>

                        <div>
                          <label className="block text-xs font-bold text-wise-ink mb-1.5">
                            Novo Cartão Virgem de Destino (Saldo R$ 0,00)
                          </label>
                          <div className="flex gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                unlockAudioFeedback();
                                setScannerTarget('transferTarget');
                              }}
                              className="min-h-[48px] inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-wise-forest px-3.5 py-2.5 text-xs font-extrabold text-wise-lime"
                            >
                              <Camera className="h-4 w-4" aria-hidden="true" />
                              Ler QR
                            </button>
                            <input
                              type="text"
                              required
                              value={targetCardInput}
                              onChange={(e) => {
                                setTargetCardInput(e.target.value);
                                setTransferIdempotencyKey(generateUUID());
                              }}
                              placeholder="Código do novo cartão (ex: KRM-1005)"
                              className="w-full min-h-[48px] rounded-xl border border-wise-border bg-white px-3.5 py-2.5 text-sm font-mono uppercase"
                            />
                          </div>
                        </div>

                        <button
                          type="submit"
                          disabled={transferSubmitting || !targetCardInput.trim()}
                          className="w-full min-h-[50px] inline-flex items-center justify-center gap-2 rounded-full bg-wise-danger py-3 text-xs font-extrabold text-white hover:opacity-90 disabled:opacity-50"
                        >
                          <CreditCard className="h-4 w-4" aria-hidden="true" />
                          {transferSubmitting
                            ? 'Transferindo Saldo Atomicamente...'
                            : 'Bloquear Cartão Antigo e Transferir Saldo'}
                        </button>
                      </form>
                    )}
                  </div>
                )}

                {/* ABA 4: FECHAMENTO DE TURNO */}
                {activeTab === 'close' && metrics && (
                  <form
                    onSubmit={handleCloseShift}
                    className="rounded-2xl bg-white p-5 sm:p-6 border border-wise-border space-y-4"
                  >
                    <h3 className="text-base font-extrabold text-wise-ink">
                      Conferência e Fechamento de Turno
                    </h3>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs tabular-money">
                      <div className="rounded-xl bg-wise-canvas border border-wise-border p-4 space-y-1.5">
                        <p className="font-extrabold text-wise-ink uppercase">
                          Gaveta (Dinheiro Físico)
                        </p>
                        <div className="flex justify-between">
                          <span>(+) Fundo de Troco:</span>
                          <strong>{formatBRL(metrics.openingFloatCents)}</strong>
                        </div>
                        <div className="flex justify-between text-wise-forest">
                          <span>(+) Recargas em Dinheiro:</span>
                          <strong>{formatBRL(metrics.cashRechargesCents)}</strong>
                        </div>
                        <div className="flex justify-between text-wise-danger">
                          <span>(-) Reembolsos Pagos:</span>
                          <strong>{formatBRL(metrics.cashRefundsCents)}</strong>
                        </div>
                        <div className="flex justify-between border-t border-wise-border pt-2 text-sm font-extrabold text-wise-ink">
                          <span>Esperado na Gaveta:</span>
                          <span>
                            {formatBRL(metrics.expectedCashInDrawerCents)}
                          </span>
                        </div>
                      </div>

                      <div className="rounded-xl bg-wise-lime-soft/60 border border-wise-forest/20 p-4 space-y-1.5">
                        <p className="font-extrabold text-wise-forest uppercase">
                          Maquininhas (POS)
                        </p>
                        <div className="flex justify-between">
                          <span>Cartão de Débito:</span>
                          <strong>{formatBRL(metrics.posDebitCents)}</strong>
                        </div>
                        <div className="flex justify-between">
                          <span>Cartão de Crédito:</span>
                          <strong>{formatBRL(metrics.posCreditCents)}</strong>
                        </div>
                        <div className="flex justify-between border-t border-wise-forest/20 pt-2 text-sm font-extrabold text-wise-forest">
                          <span>Total Esperado POS:</span>
                          <span>{formatBRL(metrics.expectedPosTotalCents)}</span>
                        </div>
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-extrabold text-wise-ink mb-1.5">
                        Valor Contado Fisicamente em Espécie (R$) *
                      </label>
                      <input
                        type="text"
                        required
                        value={countedCashStr}
                        onChange={(e) => setCountedCashStr(e.target.value)}
                        className="w-full min-h-[52px] rounded-xl border border-wise-border px-4 py-3 text-xl font-extrabold text-wise-ink tabular-money"
                      />
                      <p className="mt-1.5 text-xs font-extrabold tabular-money">
                        Conferência:{' '}
                        {liveDiffCents === 0 ? (
                          <span className="text-wise-forest">
                            Caixa Bateu Exato (R$ 0,00)
                          </span>
                        ) : liveDiffCents > 0 ? (
                          <span className="text-wise-forest">
                            Sobra de Caixa: +{formatBRL(liveDiffCents)}
                          </span>
                        ) : (
                          <span className="text-wise-danger">
                            Quebra de Caixa: {formatBRL(liveDiffCents)}
                          </span>
                        )}
                      </p>
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-wise-muted mb-1">
                        Observações de Fechamento (opcional)
                      </label>
                      <textarea
                        rows={2}
                        value={closeNotes}
                        onChange={(e) => setCloseNotes(e.target.value)}
                        placeholder="Justificativa de eventual diferença para a tesouraria..."
                        className="w-full rounded-xl border border-wise-border px-3.5 py-2.5 text-xs"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={closingSubmitting}
                      className="w-full min-h-[52px] rounded-full bg-wise-forest py-3.5 text-sm font-extrabold text-wise-lime hover:bg-wise-forest-hover disabled:opacity-50 transition"
                    >
                      {closingSubmitting
                        ? 'Encerrando Turno...'
                        : 'Confirmar e Fechar Turno de Caixa'}
                    </button>
                  </form>
                )}
              </>
            )}
          </>
        )}
      </main>

      <QrScannerModal
        open={Boolean(scannerTarget)}
        onScan={handleQrScanned}
        onClose={() => setScannerTarget(null)}
      />
    </div>
  );
}
