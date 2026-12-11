import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  History,
  Minus,
  QrCode,
  RotateCcw,
  Trash2,
  UtensilsCrossed,
  XCircle,
} from 'lucide-react';
import AppHeader from '../components/AppHeader';
import QrScannerModal from '../components/QrScannerModal';
import { apiRequest } from '../lib/api';
import {
  playErrorFeedback,
  playSuccessFeedback,
  unlockAudioFeedback,
} from '../lib/feedback';
import { formatBRL, formatDateTime, generateUUID } from '../lib/format';

const ACCENT_DOTS = {
  amber: 'bg-amber-500',
  yellow: 'bg-yellow-500',
  emerald: 'bg-wise-forest',
  sky: 'bg-sky-600',
  rose: 'bg-wise-danger',
  red: 'bg-wise-danger',
  purple: 'bg-wise-forest',
  orange: 'bg-orange-500',
};

export default function StallPage() {
  const [stalls, setStalls] = useState([]);
  const [selectedStallId, setSelectedStallId] = useState('');
  const [loading, setLoading] = useState(true);

  const [cart, setCart] = useState({});
  const [cartIdempotencyKey, setCartIdempotencyKey] = useState(() =>
    generateUUID()
  );

  const [scannerOpen, setScannerOpen] = useState(false);
  const [charging, setCharging] = useState(false);
  const [fullScreenFeedback, setFullScreenFeedback] = useState(null);

  const [showHistory, setShowHistory] = useState(false);
  const [recentSales, setRecentSales] = useState([]);
  const [reversingId, setReversingId] = useState('');

  const loadStalls = useCallback(async () => {
    try {
      const res = await apiRequest('/api/stall/my-stalls');
      const list = res.stalls || [];
      setStalls(list);
      if (list.length > 0 && !selectedStallId) {
        setSelectedStallId(list[0].id);
      }
    } catch (_err) {
      // Tratado na tela vazia
    } finally {
      setLoading(false);
    }
  }, [selectedStallId]);

  useEffect(() => {
    loadStalls();
  }, [loadStalls]);

  const currentStall = useMemo(
    () => stalls.find((s) => s.id === selectedStallId) || null,
    [stalls, selectedStallId]
  );

  const loadRecentSales = useCallback(async () => {
    if (!selectedStallId) return;
    try {
      const res = await apiRequest(
        `/api/stall/${selectedStallId}/recent-sales`
      );
      setRecentSales(res.sales || []);
    } catch (_err) {
      // Ignorado
    }
  }, [selectedStallId]);

  useEffect(() => {
    if (showHistory && selectedStallId) {
      loadRecentSales();
    }
  }, [showHistory, selectedStallId, loadRecentSales]);

  const addProduct = (productId) => {
    setCart((prev) => ({
      ...prev,
      [productId]: (prev[productId] || 0) + 1,
    }));
    setCartIdempotencyKey(generateUUID());
  };

  const decrementProduct = (e, productId) => {
    e.stopPropagation();
    setCart((prev) => {
      const current = prev[productId] || 0;
      if (current <= 1) {
        const next = { ...prev };
        delete next[productId];
        return next;
      }
      return { ...prev, [productId]: current - 1 };
    });
    setCartIdempotencyKey(generateUUID());
  };

  const clearCart = () => {
    setCart({});
    setCartIdempotencyKey(generateUUID());
  };

  const { totalCents, totalItems, cartItemsPayload } = useMemo(() => {
    if (!currentStall) {
      return { totalCents: 0, totalItems: 0, cartItemsPayload: [] };
    }
    let sum = 0;
    let count = 0;
    const payload = [];

    for (const prod of currentStall.products || []) {
      const qty = cart[prod.id] || 0;
      if (qty > 0) {
        sum += prod.priceCents * qty;
        count += qty;
        payload.push({ productId: prod.id, quantity: qty });
      }
    }
    return { totalCents: sum, totalItems: count, cartItemsPayload: payload };
  }, [currentStall, cart]);

  const handleOpenScanner = () => {
    if (totalItems === 0 || charging) return;
    unlockAudioFeedback();
    setScannerOpen(true);
  };

  const handleQrScanned = useCallback(
    async (qrContent) => {
      setScannerOpen(false);
      if (!currentStall || cartItemsPayload.length === 0) return;

      setCharging(true);
      try {
        const res = await apiRequest('/api/stall/charge', {
          method: 'POST',
          body: {
            stallId: currentStall.id,
            qrContent,
            items: cartItemsPayload,
            idempotencyKey: cartIdempotencyKey,
          },
        });

        playSuccessFeedback();
        setFullScreenFeedback({
          type: 'success',
          amountCents: res.transaction.amountCents,
          remainingBalanceCents: res.card.remainingBalanceCents,
          shortCode: res.card.shortCode,
        });

        setCart({});
        setCartIdempotencyKey(generateUUID());

        setTimeout(() => {
          setFullScreenFeedback((curr) =>
            curr?.type === 'success' ? null : curr
          );
        }, 1500);
      } catch (err) {
        playErrorFeedback();
        if (err.code === 'INSUFFICIENT_BALANCE' && err.details) {
          setFullScreenFeedback({
            type: 'insufficient',
            currentBalanceCents: err.details.currentBalanceCents,
            missingCents: err.details.missingCents,
            requiredCents: err.details.requiredCents,
            shortCode: err.details.shortCode,
          });
        } else {
          setFullScreenFeedback({
            type: 'error',
            title:
              err.code === 'CARD_NOT_ACTIVE'
                ? 'CARTÃO BLOQUEADO / ENCERRADO'
                : 'COBRANÇA RECUSADA',
            message: err.message || 'Erro ao processar QR Code.',
          });
        }
      } finally {
        setCharging(false);
      }
    },
    [currentStall, cartItemsPayload, cartIdempotencyKey]
  );

  const handleReverseSale = async (saleId) => {
    setReversingId(saleId);
    try {
      await apiRequest(`/api/stall/transactions/${saleId}/reverse`, {
        method: 'POST',
        body: { idempotencyKey: `ui-rev-${saleId}` },
      });
      playSuccessFeedback();
      await loadRecentSales();
    } catch (err) {
      playErrorFeedback();
      setFullScreenFeedback({
        type: 'error',
        title: 'NÃO FOI POSSÍVEL ESTORNAR',
        message: err.message,
      });
    } finally {
      setReversingId('');
    }
  };

  return (
    <div className="min-h-screen bg-wise-canvas pb-32 select-none">
      <AppHeader
        subtitle={
          currentStall
            ? `${currentStall.name} • ${currentStall.event?.name || ''}`
            : 'PDV Rápido de Barraca'
        }
      />

      <main className="mx-auto max-w-4xl px-4 py-4 sm:px-6">
        {loading ? (
          <div className="p-12 text-center text-sm text-wise-muted">
            Carregando produtos da barraca...
          </div>
        ) : !currentStall ? (
          <div className="mt-6 rounded-2xl bg-white p-8 text-center border border-wise-border">
            <p className="text-sm font-extrabold text-wise-ink">
              Nenhuma barraca ativa atribuída ao seu usuário.
            </p>
            <p className="mt-1 text-xs text-wise-muted">
              Solicite ao administrador do evento o vínculo na aba Operadores.
            </p>
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between gap-2 mb-4">
              {stalls.length > 1 ? (
                <select
                  aria-label="Selecionar barraca"
                  value={selectedStallId}
                  onChange={(e) => {
                    setSelectedStallId(e.target.value);
                    clearCart();
                    setShowHistory(false);
                  }}
                  className="min-h-[44px] rounded-xl border border-wise-border bg-white px-3.5 py-2 text-sm font-extrabold text-wise-ink"
                >
                  {stalls.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              ) : (
                <h1 className="text-lg font-extrabold text-wise-ink truncate">
                  {currentStall.name}
                </h1>
              )}

              <button
                type="button"
                onClick={() => setShowHistory((prev) => !prev)}
                className={`min-h-[44px] inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-extrabold transition ${
                  showHistory
                    ? 'bg-wise-forest text-wise-lime'
                    : 'bg-white text-wise-ink border border-wise-border hover:border-wise-forest/50'
                }`}
              >
                <History className="h-4 w-4" aria-hidden="true" />
                {showHistory ? 'Voltar aos Produtos' : 'Últimas 10 Vendas'}
              </button>
            </div>

            {showHistory ? (
              <section className="rounded-2xl bg-white p-4 sm:p-5 border border-wise-border space-y-3">
                <div className="flex items-center justify-between border-b border-wise-border pb-3">
                  <h2 className="text-sm font-extrabold text-wise-ink">
                    Últimas 10 Vendas da Barraca
                  </h2>
                  <button
                    type="button"
                    onClick={loadRecentSales}
                    className="text-xs font-extrabold text-wise-forest underline"
                  >
                    Atualizar
                  </button>
                </div>

                {!recentSales.length ? (
                  <p className="py-8 text-center text-xs text-wise-muted">
                    Nenhuma venda realizada nesta barraca ainda.
                  </p>
                ) : (
                  <div className="divide-y divide-wise-border/70">
                    {recentSales.map((sale) => (
                      <div
                        key={sale.id}
                        className="flex flex-wrap items-center justify-between gap-2 py-3 text-xs"
                      >
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-bold text-wise-ink">
                              {sale.cardShortCode}
                            </span>
                            <span className="text-wise-muted">
                              {formatDateTime(sale.createdAt)}
                            </span>
                            {sale.alreadyReversed && (
                              <span className="rounded-full bg-wise-warning-soft px-2 py-0.5 text-[10px] font-extrabold text-wise-warning">
                                ESTORNADA
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 text-wise-muted">
                            {Array.isArray(sale.itemsJson)
                              ? sale.itemsJson
                                  .map((i) => `${i.quantity}x ${i.name}`)
                                  .join(', ')
                              : 'Venda'}
                          </p>
                        </div>

                        <div className="flex items-center gap-3">
                          <span
                            className={`text-sm font-extrabold tabular-money ${
                              sale.alreadyReversed
                                ? 'line-through text-wise-muted'
                                : 'text-wise-ink'
                            }`}
                          >
                            {formatBRL(sale.amountCents)}
                          </span>

                          {sale.canReverse && (
                            <button
                              type="button"
                              disabled={reversingId === sale.id}
                              onClick={() => handleReverseSale(sale.id)}
                              className="min-h-[38px] inline-flex items-center gap-1 rounded-full bg-wise-danger-soft border border-wise-danger/30 px-3.5 py-1.5 text-xs font-extrabold text-wise-danger hover:bg-wise-danger hover:text-white transition"
                            >
                              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                              {reversingId === sale.id
                                ? 'Estornando...'
                                : 'Estornar'}
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            ) : (
              /* GRADE DE PRODUTOS — FOCO EM COBRANÇA < 3 SEGUNDOS */
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                {currentStall.products?.map((prod) => {
                  const qty = cart[prod.id] || 0;
                  const dotClass = ACCENT_DOTS[prod.color] || 'bg-wise-forest';

                  return (
                    <div
                      key={prod.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => addProduct(prod.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          addProduct(prod.id);
                        }
                      }}
                      className={`relative flex flex-col justify-between rounded-2xl border-2 p-4 min-h-[132px] transition cursor-pointer ${
                        qty > 0
                          ? 'border-wise-forest bg-wise-lime-soft'
                          : 'border-wise-border bg-white hover:border-wise-forest/40 active:bg-wise-canvas'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span
                            className={`h-2.5 w-2.5 rounded-full ${dotClass}`}
                            aria-hidden="true"
                          />
                          <UtensilsCrossed
                            className="h-4 w-4 text-wise-muted"
                            aria-hidden="true"
                          />
                        </div>

                        {qty > 0 && (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={(e) => decrementProduct(e, prod.id)}
                              className="flex h-10 w-10 items-center justify-center rounded-full bg-white border border-wise-forest/30 text-wise-forest hover:bg-wise-danger hover:text-white hover:border-wise-danger transition"
                              aria-label={`Diminuir quantidade de ${prod.name}`}
                            >
                              <Minus className="h-4 w-4 stroke-[2.75]" aria-hidden="true" />
                            </button>
                            <span className="flex h-10 min-w-[40px] items-center justify-center rounded-full bg-wise-forest px-2.5 text-sm font-extrabold text-wise-lime tabular-money">
                              {qty}
                            </span>
                          </div>
                        )}
                      </div>

                      <div className="mt-3">
                        <p className="text-sm font-extrabold leading-snug text-wise-ink line-clamp-2">
                          {prod.name}
                        </p>
                        <p className="mt-1 text-lg font-extrabold text-wise-forest tabular-money">
                          {formatBRL(prod.priceCents)}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </main>

      {/* BARRA INFERIOR FIXA COM TOTAL E BOTÃO PILL BRIGHT LIME */}
      {currentStall && !showHistory && (
        <div className="fixed bottom-0 inset-x-0 z-30 border-t border-wise-border bg-white px-4 py-3">
          <div className="mx-auto flex max-w-4xl items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              {totalItems > 0 && (
                <button
                  type="button"
                  onClick={clearCart}
                  className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full border border-wise-border bg-wise-canvas text-wise-muted hover:bg-wise-danger-soft hover:text-wise-danger transition"
                  aria-label="Limpar carrinho"
                >
                  <Trash2 className="h-5 w-5" aria-hidden="true" />
                </button>
              )}
              <div>
                <p className="text-[11px] font-bold uppercase tracking-wide text-wise-muted">
                  Total ({totalItems} {totalItems === 1 ? 'item' : 'itens'})
                </p>
                <p className="text-2xl font-extrabold leading-none text-wise-ink tabular-money">
                  {formatBRL(totalCents)}
                </p>
              </div>
            </div>

            <button
              type="button"
              disabled={totalItems === 0 || charging}
              onClick={handleOpenScanner}
              className="flex-1 max-w-xs sm:max-w-sm min-h-[56px] inline-flex items-center justify-center gap-2 rounded-full bg-wise-lime px-6 py-3.5 text-sm sm:text-base font-extrabold uppercase tracking-wide text-wise-forest hover:bg-wise-lime-hover disabled:bg-wise-border disabled:text-wise-muted transition"
            >
              <QrCode className="h-5 w-5 shrink-0 stroke-[2.25]" aria-hidden="true" />
              {charging ? 'COBRANDO...' : 'COBRAR (LER QR CODE)'}
            </button>
          </div>
        </div>
      )}

      <QrScannerModal
        open={scannerOpen}
        title={`Cobrar ${formatBRL(totalCents)}`}
        subtitle={`${currentStall?.name || ''} • Aponte para o cartão do cliente`}
        onScan={handleQrScanned}
        onClose={() => setScannerOpen(false)}
      />

      {/* FEEDBACK TELA CHEIA: BRIGHT LIME WISE (#9FE870 + #163300) = SUCESSO | CRIMSON = ERRO */}
      {fullScreenFeedback && (
        <div
          role="alert"
          onClick={() => setFullScreenFeedback(null)}
          className={`fixed inset-0 z-50 flex flex-col items-center justify-center p-6 text-center transition ${
            fullScreenFeedback.type === 'success'
              ? 'bg-wise-lime text-wise-forest'
              : 'bg-wise-danger text-white'
          }`}
        >
          {fullScreenFeedback.type === 'success' ? (
            <div className="max-w-sm space-y-4">
              <CheckCircle2
                className="mx-auto h-24 w-24 text-wise-forest stroke-[2]"
                aria-hidden="true"
              />
              <h2 className="text-3xl font-extrabold uppercase tracking-tight">
                VENDA APROVADA
              </h2>
              <p className="text-2xl font-extrabold tabular-money">
                {formatBRL(fullScreenFeedback.amountCents)}
              </p>
              <div className="rounded-2xl bg-wise-forest text-white px-6 py-4">
                <p className="text-xs font-bold uppercase tracking-wide text-wise-lime">
                  Saldo restante ({fullScreenFeedback.shortCode})
                </p>
                <p className="mt-1 text-3xl font-extrabold tabular-money">
                  {formatBRL(fullScreenFeedback.remainingBalanceCents)}
                </p>
              </div>
            </div>
          ) : fullScreenFeedback.type === 'insufficient' ? (
            <div className="max-w-md space-y-4">
              <XCircle className="mx-auto h-24 w-24 text-white" aria-hidden="true" />
              <h2 className="text-3xl font-extrabold uppercase tracking-tight">
                SALDO INSUFICIENTE
              </h2>
              <p className="text-base font-bold text-white/95 tabular-money">
                Saldo insuficiente — Saldo atual:{' '}
                {formatBRL(fullScreenFeedback.currentBalanceCents)} | Faltam:{' '}
                {formatBRL(fullScreenFeedback.missingCents)}
              </p>
              <div className="grid grid-cols-2 gap-3 rounded-2xl bg-black/25 p-4 text-left">
                <div>
                  <span className="text-xs uppercase text-white/80">
                    Saldo Atual
                  </span>
                  <p className="text-2xl font-extrabold tabular-money">
                    {formatBRL(fullScreenFeedback.currentBalanceCents)}
                  </p>
                </div>
                <div>
                  <span className="text-xs uppercase text-white/80">
                    Faltam
                  </span>
                  <p className="text-2xl font-extrabold text-wise-lime tabular-money">
                    {formatBRL(fullScreenFeedback.missingCents)}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setFullScreenFeedback(null)}
                className="mt-4 w-full min-h-[52px] rounded-full bg-white py-3.5 text-sm font-extrabold uppercase text-wise-danger"
              >
                Voltar ao Carrinho
              </button>
            </div>
          ) : (
            <div className="max-w-md space-y-4">
              <XCircle className="mx-auto h-24 w-24 text-white" aria-hidden="true" />
              <h2 className="text-2xl font-extrabold uppercase">
                {fullScreenFeedback.title}
              </h2>
              <p className="text-base font-semibold text-white/90">
                {fullScreenFeedback.message}
              </p>
              <button
                type="button"
                onClick={() => setFullScreenFeedback(null)}
                className="mt-4 w-full min-h-[52px] rounded-full bg-white py-3.5 text-sm font-extrabold uppercase text-wise-danger"
              >
                Fechar
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
