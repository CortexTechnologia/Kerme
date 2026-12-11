import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { QRCodeSVG } from 'qrcode.react';
import {
  Check,
  CheckCircle2,
  ChevronRight,
  Copy,
  CreditCard,
  Lock,
  QrCode,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  UtensilsCrossed,
  Zap,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { playSuccessFeedback } from '../lib/feedback';
import {
  calculateClientGrossUp,
  tokenizeCreditCardInBrowser,
} from '../lib/cardTokenizer';
import KermeLogo from '../components/KermeLogo';
import LegalTermsModal from '../components/LegalTermsModal';
import {
  formatBRL,
  formatDateTime,
  generateUUID,
  parseBRLToCents,
  TX_TYPE_META,
} from '../lib/format';

const QUICK_RECHARGE_CENTS = [2000, 3000, 5000, 10000];

export default function PublicCardPage() {
  const { publicToken } = useParams();

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');

  // Fluxo de Checkout Híbrido (Pix Woovi + Cartão Asaas Tokenizado)
  const [showCheckoutPanel, setShowCheckoutPanel] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState('PIX'); // 'PIX' | 'CREDIT_CARD'
  const [amountStr, setAmountStr] = useState('30,00');
  const [checkoutIdempotencyKey, setCheckoutIdempotencyKey] = useState(() =>
    generateUUID()
  );
  const [submittingCheckout, setSubmittingCheckout] = useState(false);
  const [activePayment, setActivePayment] = useState(null);
  const [copiedPix, setCopiedPix] = useState(false);
  const [approvedToast, setApprovedToast] = useState(false);
  const [simulatingMock, setSimulatingMock] = useState(false);

  // Aceite legal do participante (Taxa de Conveniência, Reembolso e Saldo Residual)
  const [acceptedParticipantTerms, setAcceptedParticipantTerms] = useState(false);
  const [participantTermsDoc, setParticipantTermsDoc] = useState(null);
  const [loadingParticipantTerms, setLoadingParticipantTerms] = useState(false);
  const [showParticipantTermsModal, setShowParticipantTermsModal] = useState(false);

  const openParticipantTermsModal = async () => {
    setShowParticipantTermsModal(true);
    if (participantTermsDoc) return;
    setLoadingParticipantTerms(true);
    try {
      const res = await apiRequest('/api/public/legal/terms/PARTICIPANT_RECHARGE_TERMS', {
        auth: false,
      });
      setParticipantTermsDoc(res.document || null);
    } catch (_e) {
      // Fallback já tratado no modal
    } finally {
      setLoadingParticipantTerms(false);
    }
  };

  // Campos de Cartão (tokenizados estritamente no navegador — nunca trafegam brutos ao Node.js)
  const [cardForm, setCardForm] = useState({
    holderName: '',
    number: '',
    expiry: '',
    cvv: '',
    cpfCnpj: '',
  });

  const loadCardData = useCallback(async () => {
    try {
      const res = await apiRequest(`/api/public/cards/${publicToken}`, {
        auth: false,
      });
      setData(res);
      const pending = res.pendingPayment || res.pendingPix;
      if (pending && !activePayment) {
        setActivePayment(pending);
      }
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setLoading(false);
    }
  }, [publicToken, activePayment]);

  useEffect(() => {
    loadCardData();
  }, [loadCardData]);

  // Polling automático do status da cobrança (Woovi Pix ou Asaas Cartão) a cada 3s
  useEffect(() => {
    if (!activePayment || activePayment.status !== 'PENDING') return undefined;

    const interval = setInterval(async () => {
      try {
        const res = await apiRequest(
          `/api/public/cards/${publicToken}/checkout/${activePayment.id}`,
          { auth: false }
        );
        if (res.paymentIntent.status === 'APPROVED') {
          playSuccessFeedback();
          setActivePayment(null);
          setShowCheckoutPanel(false);
          setApprovedToast(true);
          await loadCardData();
          setTimeout(() => setApprovedToast(false), 6000);
        }
      } catch (_err) {
        // Oscilação de rede ignorada
      }
    }, 3000);

    return () => clearInterval(interval);
  }, [activePayment, publicToken, loadCardData]);

  const creditAmountCents = useMemo(() => parseBRLToCents(amountStr), [amountStr]);
  const minCreditCardCents = data?.event?.minCreditCardCents || 2500;
  const isCardAllowedForAmount = creditAmountCents >= minCreditCardCents;

  // Se o participante baixar o valor abaixo de R$ 25,00 enquanto está no Cartão, retorna para Pix
  useEffect(() => {
    if (paymentMethod === 'CREDIT_CARD' && !isCardAllowedForAmount) {
      setPaymentMethod('PIX');
    }
  }, [paymentMethod, isCardAllowedForAmount]);

  const breakdown = useMemo(
    () =>
      calculateClientGrossUp(
        creditAmountCents,
        paymentMethod,
        data?.event?.feeConfig
      ),
    [creditAmountCents, paymentMethod, data?.event?.feeConfig]
  );

  const handleCheckoutSubmit = async (e) => {
    e.preventDefault();
    setErrorMsg('');

    if (data?.event && creditAmountCents < data.event.minRechargeCents) {
      setErrorMsg(
        `O valor mínimo para recarga é ${formatBRL(
          data.event.minRechargeCents
        )}.`
      );
      return;
    }

    if (paymentMethod === 'CREDIT_CARD' && creditAmountCents < minCreditCardCents) {
      setErrorMsg(
        `Cartão de Crédito disponível apenas para recargas a partir de ${formatBRL(
          minCreditCardCents
        )}.`
      );
      return;
    }

    if (!acceptedParticipantTerms) {
      setErrorMsg(
        'Aceite os Termos do Cartão Cashless, Taxa de Conveniência e Saldo Residual para continuar.'
      );
      return;
    }

    setSubmittingCheckout(true);
    try {
      let creditCardToken;
      if (paymentMethod === 'CREDIT_CARD') {
        const tokenized = await tokenizeCreditCardInBrowser(cardForm);
        creditCardToken = tokenized.creditCardToken;
      }

      const res = await apiRequest(`/api/public/cards/${publicToken}/checkout`, {
        method: 'POST',
        auth: false,
        body: {
          creditAmountCents,
          paymentMethod,
          ...(creditCardToken ? { creditCardToken } : {}),
          idempotencyKey: checkoutIdempotencyKey,
          acceptedTerms: true,
          ...(data?.event?.legalTerms?.version
            ? { termsVersion: data.event.legalTerms.version }
            : {}),
        },
      });

      // Limpa dados do formulário de cartão da memória imediatamente
      if (paymentMethod === 'CREDIT_CARD') {
        setCardForm({
          holderName: '',
          number: '',
          expiry: '',
          cvv: '',
          cpfCnpj: '',
        });
      }

      if (res.approvedImmediately || res.paymentIntent?.status === 'APPROVED') {
        playSuccessFeedback();
        setActivePayment(null);
        setShowCheckoutPanel(false);
        setCheckoutIdempotencyKey(generateUUID());
        setApprovedToast(true);
        await loadCardData();
        setTimeout(() => setApprovedToast(false), 6000);
      } else {
        setActivePayment(res.paymentIntent);
      }
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setSubmittingCheckout(false);
    }
  };

  const handleCopyPixCode = async () => {
    if (!activePayment?.qrCode) return;
    try {
      await navigator.clipboard.writeText(activePayment.qrCode);
      setCopiedPix(true);
      setTimeout(() => setCopiedPix(false), 2500);
    } catch (_e) {
      const el = document.createElement('textarea');
      el.value = activePayment.qrCode;
      document.body.appendChild(el);
      el.select();
      document.execCommand('copy');
      el.remove();
      setCopiedPix(true);
      setTimeout(() => setCopiedPix(false), 2500);
    }
  };

  const handleSimulateMockApproval = async () => {
    if (!activePayment) return;
    setSimulatingMock(true);
    setErrorMsg('');
    try {
      await apiRequest(
        `/api/public/cards/${publicToken}/checkout/${activePayment.id}/mock-approve`,
        {
          method: 'POST',
          auth: false,
        }
      );
      playSuccessFeedback();
      setActivePayment(null);
      setShowCheckoutPanel(false);
      setCheckoutIdempotencyKey(generateUUID());
      setApprovedToast(true);
      await loadCardData();
      setTimeout(() => setApprovedToast(false), 6000);
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setSimulatingMock(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-wise-forest text-white p-6">
        <div className="text-center space-y-3">
          <div className="mx-auto h-8 w-8 animate-spin rounded-full border-4 border-wise-lime border-t-transparent" />
          <p className="text-xs font-medium text-white/80">
            Consultando saldo do cartão...
          </p>
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-wise-canvas p-6">
        <div className="max-w-sm rounded-3xl bg-white border border-wise-border p-7 text-center space-y-3">
          <ShieldAlert
            className="mx-auto h-10 w-10 text-wise-danger"
            aria-hidden="true"
          />
          <h1 className="text-base font-extrabold text-wise-ink">
            Cartão Não Encontrado
          </h1>
          <p className="text-xs text-wise-muted">
            {errorMsg || 'Verifique o QR Code do seu cartão no Caixa Central.'}
          </p>
        </div>
      </div>
    );
  }

  const { card, event, statement } = data;
  const canRechargeOnline =
    card.status === 'ACTIVE' &&
    event.status === 'ACTIVE' &&
    (event.pixReady || event.cardReady);

  return (
    <div className="min-h-screen bg-wise-canvas flex flex-col justify-between">
      <div>
        <header className="bg-wise-forest text-white px-4 pt-6 pb-8">
          <div className="mx-auto max-w-md space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <KermeLogo className="h-10 w-10 shrink-0" />
                <div className="min-w-0">
                  <p className="truncate text-[11px] font-bold uppercase tracking-wider text-wise-lime">
                    {event.organizationName}
                  </p>
                  <h1 className="mt-0.5 truncate text-lg font-extrabold leading-tight text-white">
                    {event.name}
                  </h1>
                </div>
              </div>

              <button
                type="button"
                onClick={loadCardData}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-wise-forest-soft text-wise-lime hover:bg-wise-forest-hover transition"
                aria-label="Atualizar saldo"
              >
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="rounded-2xl bg-wise-forest-soft border border-white/10 p-5">
              <div className="flex items-center justify-between text-xs text-white/80">
                <span className="font-medium">Saldo disponível</span>
                <span className="rounded-md bg-wise-forest px-2.5 py-0.5 font-mono text-xs font-bold text-wise-lime">
                  {card.shortCode}
                </span>
              </div>

              <p className="mt-2 text-4xl font-extrabold tracking-tight text-white tabular-money">
                {formatBRL(card.balanceCents)}
              </p>

              <div className="mt-3.5 flex items-center justify-between text-xs">
                <span className="text-white/75">
                  {card.holderName
                    ? `Portador: ${card.holderName}`
                    : 'Cartão ao portador'}
                </span>
                <span
                  className={`rounded-full px-2.5 py-0.5 text-[10px] font-extrabold ${
                    card.status === 'ACTIVE'
                      ? 'bg-wise-lime text-wise-forest'
                      : card.status === 'BLOCKED'
                        ? 'bg-wise-danger text-white'
                        : 'bg-white/20 text-white'
                  }`}
                >
                  {card.status === 'ACTIVE'
                    ? 'ATIVO'
                    : card.status === 'BLOCKED'
                      ? 'BLOQUEADO'
                      : 'ENCERRADO'}
                </span>
              </div>
            </div>

            {canRechargeOnline && !activePayment && (
              <button
                type="button"
                onClick={() => {
                  setShowCheckoutPanel((prev) => !prev);
                  setCheckoutIdempotencyKey(generateUUID());
                }}
                className="w-full min-h-[54px] inline-flex items-center justify-center gap-2 rounded-full bg-wise-lime px-6 py-3.5 text-sm font-extrabold text-wise-forest hover:bg-wise-lime-hover transition"
              >
                <Zap className="h-4 w-4 fill-current" aria-hidden="true" />
                Recarregar com Pix ou Cartão
              </button>
            )}
          </div>
        </header>

        <main className="mx-auto max-w-md px-4 py-5 space-y-4">
          {approvedToast && (
            <div
              role="status"
              className="flex items-center gap-3 rounded-2xl bg-wise-lime border border-wise-forest/20 text-wise-forest p-4"
            >
              <CheckCircle2 className="h-6 w-6 shrink-0" aria-hidden="true" />
              <div className="text-xs">
                <p className="font-extrabold text-sm">Recarga confirmada na hora!</p>
                <p className="font-medium text-wise-forest/85">
                  Seu saldo já está liberado para uso nas barracas.
                </p>
              </div>
            </div>
          )}

          {errorMsg && (
            <div
              role="alert"
              className="rounded-xl bg-wise-danger-soft border border-wise-danger/30 px-4 py-3 text-xs font-bold text-wise-danger"
            >
              {errorMsg}
            </div>
          )}

          {/* PAINEL DE CHECKOUT HÍBRIDO (WOOVI PIX + ASAAS CARTÃO TOKENIZADO + GROSS-UP) */}
          {showCheckoutPanel && !activePayment && canRechargeOnline && (
            <form
              onSubmit={handleCheckoutSubmit}
              className="rounded-2xl bg-white p-5 border border-wise-border space-y-4"
            >
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-extrabold text-wise-ink">
                  Quanto quer colocar no cartão?
                </h2>
                <span className="text-xs font-medium text-wise-muted tabular-money">
                  Mín. {formatBRL(event.minRechargeCents)}
                </span>
              </div>

              <div className="grid grid-cols-4 gap-2">
                {QUICK_RECHARGE_CENTS.map((cents) => {
                  const str = (cents / 100).toFixed(2).replace('.', ',');
                  const selected = creditAmountCents === cents;
                  return (
                    <button
                      key={cents}
                      type="button"
                      onClick={() => {
                        setAmountStr(str);
                        setCheckoutIdempotencyKey(generateUUID());
                      }}
                      className={`min-h-[44px] rounded-xl text-xs font-extrabold border tabular-money transition ${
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

              <div>
                <label
                  htmlFor="checkout-custom-amount"
                  className="block text-xs font-bold text-wise-muted mb-1.5"
                >
                  Ou digite outro valor de crédito (R$)
                </label>
                <input
                  id="checkout-custom-amount"
                  type="text"
                  required
                  value={amountStr}
                  onChange={(e) => {
                    setAmountStr(e.target.value);
                    setCheckoutIdempotencyKey(generateUUID());
                  }}
                  className="w-full min-h-[50px] rounded-xl border border-wise-border px-4 py-3 text-xl font-extrabold text-wise-ink tabular-money"
                />
              </div>

              {/* Seletor de Meio de Pagamento */}
              <div className="space-y-2">
                <p className="text-xs font-extrabold text-wise-ink">
                  Como prefere pagar?
                </p>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={!event.pixReady}
                    onClick={() => {
                      setPaymentMethod('PIX');
                      setCheckoutIdempotencyKey(generateUUID());
                    }}
                    className={`min-h-[56px] flex flex-col items-start justify-center rounded-xl border-2 px-3.5 py-2.5 text-left transition ${
                      paymentMethod === 'PIX'
                        ? 'border-wise-forest bg-wise-lime-soft'
                        : 'border-wise-border bg-white hover:border-wise-forest/40'
                    }`}
                  >
                    <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-wise-forest">
                      <Zap className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                      Pix
                    </span>
                    <span className="text-[10px] font-bold text-wise-forest/80">
                      Recomendado • Menor taxa
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={!event.cardReady || !isCardAllowedForAmount}
                    onClick={() => {
                      setPaymentMethod('CREDIT_CARD');
                      setCheckoutIdempotencyKey(generateUUID());
                    }}
                    className={`min-h-[56px] flex flex-col items-start justify-center rounded-xl border-2 px-3.5 py-2.5 text-left transition ${
                      paymentMethod === 'CREDIT_CARD'
                        ? 'border-wise-forest bg-wise-lime-soft'
                        : 'border-wise-border bg-white hover:border-wise-forest/40'
                    } disabled:opacity-50 disabled:cursor-not-allowed`}
                  >
                    <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-wise-ink">
                      <CreditCard className="h-3.5 w-3.5" aria-hidden="true" />
                      Cartão de Crédito
                    </span>
                    <span className="text-[10px] font-semibold text-wise-muted">
                      {!isCardAllowedForAmount
                        ? `Mínimo ${formatBRL(minCreditCardCents)}`
                        : 'Aprovação online'}
                    </span>
                  </button>
                </div>

                {!isCardAllowedForAmount && event.cardReady && (
                  <p className="text-[11px] font-medium text-wise-muted">
                    Cartão de Crédito disponível a partir de{' '}
                    <strong className="text-wise-ink">
                      {formatBRL(minCreditCardCents)}
                    </strong>
                    . Para valores menores, utilize Pix.
                  </p>
                )}
              </div>

              {/* Formulário de Cartão Tokenizado no Navegador (somente se CREDIT_CARD) */}
              {paymentMethod === 'CREDIT_CARD' && (
                <div className="space-y-3 rounded-xl bg-wise-canvas border border-wise-border p-4 text-xs">
                  <div className="flex items-center gap-1.5 font-extrabold text-wise-forest">
                    <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                    Dados do Cartão (tokenização segura no navegador)
                  </div>

                  <div>
                    <label className="block font-bold text-wise-ink mb-1">
                      Nome impresso no cartão
                    </label>
                    <input
                      type="text"
                      required
                      value={cardForm.holderName}
                      onChange={(e) =>
                        setCardForm({ ...cardForm, holderName: e.target.value })
                      }
                      placeholder="MARIA DA SILVA"
                      className="w-full min-h-[44px] rounded-xl border border-wise-border bg-white px-3 py-2 text-sm uppercase"
                    />
                  </div>

                  <div>
                    <label className="block font-bold text-wise-ink mb-1">
                      Número do cartão
                    </label>
                    <input
                      type="text"
                      inputMode="numeric"
                      required
                      value={cardForm.number}
                      onChange={(e) =>
                        setCardForm({ ...cardForm, number: e.target.value })
                      }
                      placeholder="0000 0000 0000 0000"
                      className="w-full min-h-[44px] rounded-xl border border-wise-border bg-white px-3 py-2 text-sm font-mono"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="block font-bold text-wise-ink mb-1">
                        Validade (MM/AA)
                      </label>
                      <input
                        type="text"
                        required
                        maxLength={7}
                        value={cardForm.expiry}
                        onChange={(e) =>
                          setCardForm({ ...cardForm, expiry: e.target.value })
                        }
                        placeholder="12/29"
                        className="w-full min-h-[44px] rounded-xl border border-wise-border bg-white px-3 py-2 text-sm font-mono"
                      />
                    </div>
                    <div>
                      <label className="block font-bold text-wise-ink mb-1">
                        CVV
                      </label>
                      <input
                        type="password"
                        inputMode="numeric"
                        required
                        maxLength={4}
                        value={cardForm.cvv}
                        onChange={(e) =>
                          setCardForm({ ...cardForm, cvv: e.target.value })
                        }
                        placeholder="123"
                        className="w-full min-h-[44px] rounded-xl border border-wise-border bg-white px-3 py-2 text-sm font-mono"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block font-bold text-wise-ink mb-1">
                      CPF/CNPJ do titular
                    </label>
                    <input
                      type="text"
                      inputMode="numeric"
                      required
                      value={cardForm.cpfCnpj}
                      onChange={(e) =>
                        setCardForm({ ...cardForm, cpfCnpj: e.target.value })
                      }
                      placeholder="000.000.000-00"
                      className="w-full min-h-[44px] rounded-xl border border-wise-border bg-white px-3 py-2 text-sm font-mono"
                    />
                  </div>
                </div>
              )}

              {/* Detalhamento Transparente da Taxa de Conveniência (Gross-Up) */}
              <div className="rounded-xl bg-wise-canvas border border-wise-border p-3.5 text-xs space-y-1.5 tabular-money">
                <div className="flex justify-between text-wise-ink">
                  <span>Crédito no Cartão da Festa</span>
                  <strong className="font-extrabold">
                    {formatBRL(breakdown.creditAmountCents)}
                  </strong>
                </div>
                <div className="flex justify-between text-wise-muted">
                  <span>Taxa de Conveniência ({paymentMethod === 'PIX' ? 'Pix' : 'Cartão'})</span>
                  <span className="font-semibold">
                    {formatBRL(breakdown.convenienceFeeCents)}
                  </span>
                </div>
                <div className="flex justify-between border-t border-wise-border pt-2 text-sm font-extrabold text-wise-forest">
                  <span>Total a Pagar</span>
                  <span>{formatBRL(breakdown.chargedTotalCents)}</span>
                </div>
              </div>

              {/* Aceite transparente do participante (Taxa de Conveniência, Reembolso e Saldo Residual) */}
              <div className="rounded-xl bg-wise-canvas border border-wise-border p-3 text-[11px] space-y-1.5">
                <label
                  htmlFor="participant-accept-terms"
                  className="flex items-start gap-2.5 cursor-pointer"
                >
                  <input
                    id="participant-accept-terms"
                    type="checkbox"
                    checked={acceptedParticipantTerms}
                    onChange={(e) => setAcceptedParticipantTerms(e.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0 rounded border-wise-border accent-wise-forest"
                  />
                  <span className="font-medium text-wise-ink leading-snug">
                    Concordo com a Taxa de Conveniência, com a regra de{' '}
                    {event.allowRefunds ? 'reembolso/saldo residual' : 'doação de saldo residual'}{' '}
                    deste evento e com os{' '}
                    <button
                      type="button"
                      onClick={openParticipantTermsModal}
                      className="font-extrabold text-wise-forest underline"
                    >
                      Termos do Cartão Cashless
                    </button>
                    .
                  </span>
                </label>
              </div>

              <button
                type="submit"
                disabled={submittingCheckout || creditAmountCents <= 0 || !acceptedParticipantTerms}
                className="w-full min-h-[52px] rounded-full bg-wise-lime px-5 py-3.5 text-sm font-extrabold text-wise-forest hover:bg-wise-lime-hover disabled:opacity-50 tabular-money transition"
              >
                {submittingCheckout
                  ? paymentMethod === 'PIX'
                    ? 'Gerando QR Code Pix...'
                    : 'Processando Cartão...'
                  : paymentMethod === 'PIX'
                    ? `Gerar Pix — Total ${formatBRL(breakdown.chargedTotalCents)}`
                    : `Pagar com Cartão — Total ${formatBRL(breakdown.chargedTotalCents)}`}
              </button>
            </form>
          )}

          <LegalTermsModal
            open={showParticipantTermsModal}
            document={participantTermsDoc}
            loading={loadingParticipantTerms}
            eventRuleNote={`${
              event.allowRefunds
                ? 'Este evento permite reembolso de saldo restante no Caixa Central antes do encerramento oficial. '
                : 'Este evento não realiza reembolso em dinheiro no Caixa. '
            }${event.residualDonationMessage}`}
            onClose={() => setShowParticipantTermsModal(false)}
            onAccept={() => setAcceptedParticipantTerms(true)}
          />

          {/* COBRANÇA PENDENTE (PIX WOOVI OU CARTÃO ASAAS) */}
          {activePayment && (
            <div className="rounded-2xl bg-white p-5 border-2 border-wise-forest space-y-4 text-center">
              <div className="flex items-center justify-between text-left">
                <div>
                  <span className="inline-flex items-center rounded-full bg-wise-lime-soft px-2.5 py-0.5 text-[10px] font-extrabold text-wise-forest">
                    {activePayment.paymentMethod === 'CREDIT_CARD'
                      ? 'AGUARDANDO CONFIRMAÇÃO DO CARTÃO'
                      : 'AGUARDANDO PAGAMENTO PIX'}
                  </span>
                  <h3 className="mt-1 text-xl font-extrabold text-wise-ink tabular-money">
                    {formatBRL(activePayment.chargedTotalCents)}
                  </h3>
                  <p className="text-[11px] text-wise-muted tabular-money">
                    Crédito: {formatBRL(activePayment.creditAmountCents)} + Conveniência:{' '}
                    {formatBRL(activePayment.convenienceFeeCents)}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setActivePayment(null);
                    setCheckoutIdempotencyKey(generateUUID());
                  }}
                  className="text-xs font-bold text-wise-muted underline hover:text-wise-ink"
                >
                  Alterar
                </button>
              </div>

              {activePayment.paymentMethod === 'PIX' && (
                <>
                  <div className="mx-auto inline-block rounded-2xl border border-wise-border p-3 bg-white">
                    {activePayment.qrCodeBase64 ? (
                      <img
                        src={
                          activePayment.qrCodeBase64.startsWith('http') ||
                          activePayment.qrCodeBase64.startsWith('data:')
                            ? activePayment.qrCodeBase64
                            : `data:image/png;base64,${activePayment.qrCodeBase64}`
                        }
                        alt="QR Code para pagamento Pix"
                        className="h-48 w-48 mx-auto"
                      />
                    ) : activePayment.qrCode ? (
                      <QRCodeSVG value={activePayment.qrCode} size={192} />
                    ) : null}
                  </div>

                  <button
                    type="button"
                    onClick={handleCopyPixCode}
                    className="w-full min-h-[52px] inline-flex items-center justify-center gap-2 rounded-full bg-wise-lime px-5 py-3.5 text-xs font-extrabold text-wise-forest hover:bg-wise-lime-hover transition"
                  >
                    {copiedPix ? (
                      <>
                        <Check className="h-4 w-4" aria-hidden="true" />
                        Código Pix copiado! Abra o app do banco
                      </>
                    ) : (
                      <>
                        <Copy className="h-4 w-4" aria-hidden="true" />
                        Copiar Código Pix (Copia e Cola)
                      </>
                    )}
                  </button>
                </>
              )}

              <p className="text-xs text-wise-muted">
                Assim que o gateway confirmar o pagamento, o crédito de{' '}
                <strong className="text-wise-ink tabular-money">
                  {formatBRL(activePayment.creditAmountCents)}
                </strong>{' '}
                entrará automaticamente no seu cartão.
              </p>

              {event.gatewayMockMode && (
                <div className="border-t border-dashed border-wise-border pt-3">
                  <button
                    type="button"
                    disabled={simulatingMock}
                    onClick={handleSimulateMockApproval}
                    className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 rounded-full bg-wise-warning-soft border border-wise-warning/30 px-4 py-2.5 text-xs font-extrabold text-wise-warning hover:opacity-90"
                  >
                    <Sparkles className="h-4 w-4" aria-hidden="true" />
                    {simulatingMock
                      ? 'Confirmando Webhook Sandbox...'
                      : activePayment.paymentMethod === 'CREDIT_CARD'
                        ? '[Sandbox] Simular Aprovação Cartão (Webhook Asaas)'
                        : '[Sandbox] Simular Aprovação Pix (Webhook Woovi)'}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Atalho para Página Dedicada de Cardápio e Atrações */}
          <Link
            to={`/c/${publicToken}/cardapio`}
            className="flex min-h-[68px] items-center justify-between gap-3 rounded-2xl bg-white px-4 py-3.5 border border-wise-border hover:border-wise-forest transition"
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-wise-lime text-wise-forest">
                <UtensilsCrossed className="h-5 w-5" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-extrabold text-wise-ink">
                  Cardápio e Atrações
                </p>
                <p className="truncate text-xs text-wise-muted">
                  {event.activeStallsCount > 0
                    ? `Ver preços em ${event.activeStallsCount} ${
                        event.activeStallsCount === 1 ? 'barraca' : 'barracas'
                      } do evento`
                    : 'Ver bebidas, comidas e barracas do evento'}
                </p>
              </div>
            </div>
            <ChevronRight
              className="h-5 w-5 shrink-0 text-wise-forest"
              aria-hidden="true"
            />
          </Link>

          {/* Extrato Completo do Cartão */}
          <section className="rounded-2xl bg-white p-5 border border-wise-border">
            <div className="flex items-center gap-2 mb-3">
              <QrCode
                className="h-4 w-4 text-wise-forest"
                aria-hidden="true"
              />
              <h2 className="text-sm font-extrabold text-wise-ink">
                Extrato do cartão
              </h2>
            </div>

            {!statement?.length ? (
              <p className="py-6 text-center text-xs text-wise-muted">
                Nenhuma recarga ou compra registrada neste cartão ainda.
              </p>
            ) : (
              <div className="divide-y divide-wise-border/70">
                {statement.map((item) => {
                  const meta = TX_TYPE_META[item.type] || {
                    label: item.type,
                    sign: '',
                    amountClass: 'text-wise-ink',
                  };

                  return (
                    <div key={item.id} className="py-3 text-xs">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="font-bold text-wise-ink">
                            {meta.label}
                            {item.stallName ? ` — ${item.stallName}` : ''}
                          </p>
                          {Array.isArray(item.itemsJson) &&
                            item.itemsJson.length > 0 && (
                              <p className="mt-0.5 text-xs text-wise-muted">
                                {item.itemsJson
                                  .map((p) => `${p.quantity}x ${p.name}`)
                                  .join(', ')}
                              </p>
                            )}
                          <p className="mt-1 text-[11px] text-wise-muted tabular-money">
                            {formatDateTime(item.createdAt)} • Saldo após:{' '}
                            {formatBRL(item.balanceAfterCents)}
                          </p>
                        </div>

                        <span
                          className={`shrink-0 text-sm font-extrabold tabular-money ${meta.amountClass}`}
                        >
                          {meta.sign} {formatBRL(item.amountCents)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </main>
      </div>

      <footer className="mx-auto w-full max-w-md px-4 pb-8 pt-2">
        <div className="rounded-2xl bg-white border border-wise-border p-4 text-[11px] leading-relaxed text-wise-muted">
          <p className="font-bold text-wise-ink mb-1">
            Regra de Reembolso e Saldo Residual
          </p>
          <p>{event.residualDonationMessage}</p>
          <p className="mt-2 text-[10px] text-wise-muted">
            Plataforma Cashless Auditável •{' '}
            <strong className="text-wise-forest">CortexKerme</strong>
          </p>
        </div>
      </footer>
    </div>
  );
}
