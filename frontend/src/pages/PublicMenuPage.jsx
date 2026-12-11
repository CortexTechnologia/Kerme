import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  ChevronDown,
  Search,
  ShieldAlert,
  Store,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { formatBRL } from '../lib/format';
import KermeLogo from '../components/KermeLogo';

export default function PublicMenuPage() {
  const { publicToken } = useParams();

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [openStallIds, setOpenStallIds] = useState({});

  const loadMenu = useCallback(async () => {
    setErrorMsg('');
    try {
      const res = await apiRequest(`/api/public/cards/${publicToken}/menu`, {
        auth: false,
      });
      setData(res);
      // Abre a primeira barraca por padrão para indicar imediatamente o formato de lista expansível
      if (res.stalls?.length > 0) {
        setOpenStallIds({ [res.stalls[0].id]: true });
      }
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setLoading(false);
    }
  }, [publicToken]);

  useEffect(() => {
    loadMenu();
  }, [loadMenu]);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredStalls = useMemo(() => {
    const stalls = data?.stalls || [];
    if (!normalizedQuery) return stalls;

    return stalls
      .map((stall) => {
        const stallMatches = stall.name.toLowerCase().includes(normalizedQuery);
        const matchingProducts = stallMatches
          ? stall.products
          : stall.products.filter((p) =>
              p.name.toLowerCase().includes(normalizedQuery)
            );
        if (!stallMatches && matchingProducts.length === 0) return null;
        return {
          ...stall,
          products: matchingProducts,
        };
      })
      .filter(Boolean);
  }, [data, normalizedQuery]);

  const toggleStall = (stallId) => {
    setOpenStallIds((prev) => ({
      ...prev,
      [stallId]: !prev[stallId],
    }));
  };

  const allExpanded =
    filteredStalls.length > 0 &&
    filteredStalls.every((st) => Boolean(openStallIds[st.id]));

  const handleToggleAll = () => {
    if (allExpanded) {
      setOpenStallIds({});
    } else {
      const next = {};
      for (const st of filteredStalls) {
        next[st.id] = true;
      }
      setOpenStallIds(next);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-wise-forest text-white p-6">
        <div className="text-center space-y-3">
          <div className="mx-auto h-8 w-8 animate-spin rounded-full border-4 border-wise-lime border-t-transparent" />
          <p className="text-xs font-medium text-white/80">
            Carregando cardápio e atrações...
          </p>
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-wise-canvas p-6">
        <div className="max-w-sm rounded-3xl bg-white border border-wise-border p-7 text-center space-y-4">
          <ShieldAlert
            className="mx-auto h-10 w-10 text-wise-danger"
            aria-hidden="true"
          />
          <h1 className="text-base font-extrabold text-wise-ink">
            Cardápio Indisponível
          </h1>
          <p className="text-xs text-wise-muted">
            {errorMsg || 'Não foi possível carregar as barracas deste evento.'}
          </p>
          <Link
            to={`/c/${publicToken}`}
            className="inline-flex min-h-[46px] items-center justify-center gap-2 rounded-full bg-wise-lime px-5 py-2.5 text-xs font-extrabold text-wise-forest"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Voltar ao Cartão
          </Link>
        </div>
      </div>
    );
  }

  const { card, event } = data;

  return (
    <div className="min-h-screen bg-wise-canvas flex flex-col justify-between pb-8">
      <div>
        {/* Cabeçalho Fixo com Botão Voltar + Saldo Atual */}
        <header className="sticky top-0 z-20 bg-wise-forest text-white border-b border-wise-forest-soft">
          <div className="mx-auto max-w-md px-4 py-3.5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <Link
                to={`/c/${publicToken}`}
                className="inline-flex min-h-[42px] items-center gap-1.5 rounded-full bg-wise-forest-soft px-3.5 py-2 text-xs font-extrabold text-white hover:bg-wise-forest-hover transition"
              >
                <ArrowLeft className="h-4 w-4 text-wise-lime" aria-hidden="true" />
                Voltar
              </Link>

              <div className="flex items-center gap-2 rounded-full bg-wise-forest-soft border border-white/10 px-3.5 py-1.5 text-xs">
                <span className="text-white/75">Saldo:</span>
                <strong className="font-extrabold text-wise-lime tabular-money">
                  {formatBRL(card.balanceCents)}
                </strong>
              </div>
            </div>

            <div className="flex items-center gap-3">
              <KermeLogo className="h-9 w-9 shrink-0" />
              <div className="min-w-0">
                <p className="truncate text-[11px] font-bold uppercase tracking-wider text-wise-lime">
                  Cardápio e Atrações
                </p>
                <h1 className="truncate text-base font-extrabold leading-tight text-white">
                  {event.name}
                </h1>
              </div>
            </div>
          </div>
        </header>

        <main className="mx-auto max-w-md px-4 py-5 space-y-4">
          {/* Busca Rápida + Controle Expandir/Recolher */}
          <div className="space-y-2.5">
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-3.5 top-3.5 h-4 w-4 text-wise-muted"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Buscar bebida, comida, bingo ou barraca..."
                aria-label="Buscar no cardápio e atrações"
                className="w-full min-h-[48px] rounded-2xl border border-wise-border bg-white py-3 pl-10 pr-10 text-sm text-wise-ink placeholder:text-wise-muted/70 focus:border-wise-forest focus:outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Limpar busca"
                  className="absolute right-2.5 top-2.5 flex h-8 w-8 items-center justify-center rounded-full text-wise-muted hover:bg-wise-canvas"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
            </div>

            {filteredStalls.length > 1 && !normalizedQuery && (
              <div className="flex items-center justify-between px-1 text-xs">
                <span className="font-semibold text-wise-muted">
                  {filteredStalls.length} barracas e atrações disponíveis
                </span>
                <button
                  type="button"
                  onClick={handleToggleAll}
                  className="font-extrabold text-wise-forest underline"
                >
                  {allExpanded ? 'Recolher todas' : 'Expandir todas'}
                </button>
              </div>
            )}
          </div>

          {/* Lista Expansível (Sanfona) por Barraca */}
          {filteredStalls.length === 0 ? (
            <div className="rounded-2xl bg-white border border-wise-border p-8 text-center space-y-2">
              <UtensilsCrossed
                className="mx-auto h-8 w-8 text-wise-muted"
                aria-hidden="true"
              />
              <p className="text-sm font-extrabold text-wise-ink">
                {normalizedQuery
                  ? 'Nenhum item encontrado para sua busca'
                  : 'Nenhuma barraca cadastrada ainda'}
              </p>
              {normalizedQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="text-xs font-extrabold text-wise-forest underline"
                >
                  Mostrar todo o cardápio
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              {filteredStalls.map((stall) => {
                const isOpen = Boolean(normalizedQuery) || Boolean(openStallIds[stall.id]);

                return (
                  <section
                    key={stall.id}
                    className="overflow-hidden rounded-2xl bg-white border border-wise-border"
                  >
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      onClick={() => toggleStall(stall.id)}
                      className="w-full min-h-[68px] flex items-center justify-between gap-3 px-4 py-3.5 text-left hover:bg-wise-canvas/60 transition"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div
                          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition ${
                            isOpen
                              ? 'bg-wise-forest text-wise-lime'
                              : 'bg-wise-lime-soft text-wise-forest'
                          }`}
                        >
                          <Store className="h-5 w-5" aria-hidden="true" />
                        </div>
                        <div className="min-w-0">
                          <h2 className="truncate text-sm font-extrabold text-wise-ink">
                            {stall.name}
                          </h2>
                          <p className="mt-0.5 text-xs text-wise-muted tabular-money">
                            {stall.products.length}{' '}
                            {stall.products.length === 1 ? 'opção' : 'opções'}
                            {stall.minPriceCents !== null &&
                              ` • a partir de ${formatBRL(stall.minPriceCents)}`}
                          </p>
                        </div>
                      </div>

                      <ChevronDown
                        className={`h-5 w-5 shrink-0 text-wise-forest transition-transform duration-200 ${
                          isOpen ? 'rotate-180' : ''
                        }`}
                        aria-hidden="true"
                      />
                    </button>

                    {isOpen && (
                      <div className="border-t border-wise-border/80 bg-wise-canvas/40 px-4 py-1.5">
                        {stall.products.length === 0 ? (
                          <p className="py-3 text-xs text-wise-muted">
                            Nenhum item ativo nesta barraca no momento.
                          </p>
                        ) : (
                          <ul className="divide-y divide-wise-border/70">
                            {stall.products.map((prod) => (
                              <li
                                key={prod.id}
                                className="flex items-center justify-between gap-3 py-3 text-sm"
                              >
                                <span className="font-semibold text-wise-ink">
                                  {prod.name}
                                </span>
                                <span className="shrink-0 rounded-full bg-wise-lime-soft px-3 py-1 text-xs font-extrabold text-wise-forest tabular-money">
                                  {formatBRL(prod.priceCents)}
                                </span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}
                  </section>
                );
              })}
            </div>
          )}
        </main>
      </div>

      {/* Ação de retorno rápido no rodapé */}
      <div className="mx-auto w-full max-w-md px-4 pt-2">
        <Link
          to={`/c/${publicToken}`}
          className="w-full min-h-[52px] inline-flex items-center justify-center gap-2 rounded-full bg-wise-lime px-6 py-3.5 text-sm font-extrabold text-wise-forest hover:bg-wise-lime-hover transition"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Voltar para Saldo e Recarga Pix
        </Link>
      </div>
    </div>
  );
}
