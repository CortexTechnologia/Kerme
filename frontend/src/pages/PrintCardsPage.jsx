import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { QRCodeSVG } from 'qrcode.react';
import { ArrowLeft, Printer } from 'lucide-react';
import { apiRequest } from '../lib/api';

export default function PrintCardsPage() {
  const { eventId } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedBatch = searchParams.get('batchCode') || '';

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');

  const loadCards = useCallback(async () => {
    setLoading(true);
    setErrorMsg('');
    try {
      const qs = new URLSearchParams({ limit: '500' });
      if (selectedBatch) qs.set('batchCode', selectedBatch);
      const res = await apiRequest(`/api/admin/events/${eventId}/cards?${qs.toString()}`);
      setData(res);
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setLoading(false);
    }
  }, [eventId, selectedBatch]);

  useEffect(() => {
    loadCards();
  }, [loadCards]);

  return (
    <div className="min-h-screen bg-wise-canvas print:bg-white">
      <div className="no-print sticky top-0 z-20 border-b border-wise-border bg-white px-4 py-3">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Link
              to={`/admin?eventId=${eventId}`}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-wise-border px-3.5 py-1.5 text-xs font-bold text-wise-ink hover:bg-wise-canvas"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              Voltar ao Evento
            </Link>
            <div>
              <h1 className="text-sm font-extrabold text-wise-ink">
                Impressão de Cartões Cashless (Folha A4)
              </h1>
              <p className="text-xs text-wise-muted">
                {data?.cards?.length || 0} cartões prontos para corte e plastificação
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <select
              aria-label="Filtrar lote de cartões"
              value={selectedBatch}
              onChange={(e) => {
                const val = e.target.value;
                if (val) setSearchParams({ batchCode: val });
                else setSearchParams({});
              }}
              className="min-h-[40px] rounded-xl border border-wise-border px-3 py-2 text-xs font-bold text-wise-ink"
            >
              <option value="">Todos os lotes (até 500)</option>
              {data?.batches?.map((b) => (
                <option key={b} value={b}>
                  Lote: {b}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => window.print()}
              className="min-h-[40px] inline-flex items-center gap-2 rounded-full bg-wise-lime px-5 py-2 text-xs font-extrabold text-wise-forest hover:bg-wise-lime-hover"
            >
              <Printer className="h-4 w-4" aria-hidden="true" />
              Imprimir / Salvar PDF (A4)
            </button>
          </div>
        </div>
      </div>

      {errorMsg && (
        <div className="mx-auto mt-6 max-w-3xl rounded-xl bg-wise-danger-soft border border-wise-danger/30 p-4 text-xs font-bold text-wise-danger">
          {errorMsg}
        </div>
      )}

      {loading ? (
        <div className="p-12 text-center text-sm text-wise-muted">
          Preparando grade A4 de cartões QR Code...
        </div>
      ) : (
        <div className="mx-auto max-w-[210mm] bg-white p-4 sm:my-6 sm:border sm:border-wise-border print:m-0 print:p-0 print:border-none">
          <div className="grid grid-cols-2 gap-3 print:gap-2.5">
            {data?.cards?.map((card) => (
              <div
                key={card.id}
                className="print-card-item flex flex-col justify-between rounded-xl border-2 border-dashed border-wise-forest/50 p-3 bg-white"
              >
                <div className="flex items-start justify-between border-b border-wise-border pb-2">
                  <div className="min-w-0 pr-2">
                    <p className="truncate text-[10px] font-extrabold uppercase tracking-wider text-wise-forest">
                      {data.event.organizationName}
                    </p>
                    <h2 className="truncate text-xs font-extrabold text-wise-ink">
                      {data.event.name}
                    </h2>
                  </div>
                  <span className="shrink-0 rounded-md bg-wise-forest px-2 py-0.5 font-mono text-xs font-bold text-wise-lime">
                    {card.shortCode}
                  </span>
                </div>

                <div className="my-2.5 flex items-center gap-3">
                  <div className="shrink-0 rounded-lg border border-wise-border p-1.5 bg-white">
                    <QRCodeSVG
                      value={card.qrUrl}
                      size={104}
                      level="H"
                      includeMargin={false}
                    />
                  </div>
                  <div className="space-y-1 text-[10px] leading-snug text-wise-ink">
                    <p className="font-extrabold text-wise-forest">
                      Cartão Digital Cashless
                    </p>
                    <p>
                      <strong>1.</strong> Aponte a câmera do celular para consultar o saldo e{' '}
                      <strong>recarregar com Pix</strong> sem fila.
                    </p>
                    <p>
                      <strong>2.</strong> Apresente este QR Code nas barracas para pagar na hora.
                    </p>
                  </div>
                </div>

                <div className="border-t border-wise-border pt-1.5 text-[8.5px] leading-tight text-wise-muted">
                  <strong>Aviso Legal:</strong> {data.event.residualDonationMessage}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
