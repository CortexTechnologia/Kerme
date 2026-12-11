import React, { useEffect } from 'react';
import { CheckCircle2, FileText, ShieldCheck, X } from 'lucide-react';

export default function LegalTermsModal({
  open,
  document,
  loading = false,
  eventRuleNote = null,
  onClose,
  onAccept,
}) {
  useEffect(() => {
    if (!open) return undefined;
    const handleKey = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-wise-ink/65 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="legal-terms-modal-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[88vh] flex flex-col rounded-3xl bg-white border border-wise-border overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Cabeçalho */}
        <div className="flex items-start justify-between gap-3 bg-wise-forest text-white px-5 py-4 sm:px-6">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-full bg-wise-lime px-2.5 py-0.5 text-[10px] font-extrabold text-wise-forest">
                <FileText className="h-3 w-3" aria-hidden="true" />
                {document?.version ? `Versão ${document.version}` : 'Documento Oficial'}
              </span>
              {document?.hashSha256 && (
                <span className="font-mono text-[10px] text-white/70">
                  SHA-256: {document.hashSha256.slice(0, 16)}…
                </span>
              )}
            </div>
            <h2
              id="legal-terms-modal-title"
              className="mt-1.5 text-sm sm:text-base font-extrabold leading-snug text-white"
            >
              {document?.title || 'Termos de Uso e Regras Financeiras'}
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar termos"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-wise-forest-soft text-white hover:bg-wise-forest-hover transition"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Conteúdo rolável */}
        <div className="flex-1 overflow-y-auto px-5 py-5 sm:px-6 space-y-5 text-xs text-wise-ink">
          {loading ? (
            <div className="py-12 text-center text-wise-muted">
              Carregando texto integral dos termos...
            </div>
          ) : !document ? (
            <div className="py-8 text-center text-wise-danger font-bold">
              Não foi possível carregar o documento agora. Tente novamente.
            </div>
          ) : (
            <>
              {/* Pontos principais ilustrados */}
              {Array.isArray(document.summaryBullets) && document.summaryBullets.length > 0 && (
                <div className="rounded-2xl bg-wise-lime-soft border border-wise-forest/20 p-4 space-y-2">
                  <p className="text-[11px] font-extrabold uppercase tracking-wider text-wise-forest">
                    Resumo objetivo — como funciona na prática
                  </p>
                  <ul className="space-y-1.5 text-wise-forest">
                    {document.summaryBullets.map((item) => (
                      <li key={item} className="flex items-start gap-2 leading-relaxed">
                        <CheckCircle2
                          className="h-4 w-4 shrink-0 mt-0.5 text-wise-forest"
                          aria-hidden="true"
                        />
                        <span className="font-medium">{item}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Regra específica do evento (para o participante) */}
              {eventRuleNote && (
                <div className="rounded-2xl bg-wise-canvas border border-wise-border p-4 space-y-1">
                  <p className="text-[11px] font-extrabold uppercase tracking-wider text-wise-ink">
                    Regra específica deste evento
                  </p>
                  <p className="leading-relaxed text-wise-muted">{eventRuleNote}</p>
                </div>
              )}

              {/* Cláusulas completas */}
              <div className="space-y-4">
                {(document.sections || []).map((sec) => (
                  <section key={sec.heading} className="space-y-1.5">
                    <h3 className="text-xs sm:text-sm font-extrabold text-wise-ink">
                      {sec.heading}
                    </h3>
                    <p className="leading-relaxed text-wise-muted">{sec.body}</p>
                  </section>
                ))}
              </div>

              <div className="rounded-xl bg-wise-canvas border border-wise-border p-3 flex items-start gap-2 text-[11px] text-wise-muted">
                <ShieldCheck
                  className="h-4 w-4 shrink-0 text-wise-forest mt-0.5"
                  aria-hidden="true"
                />
                <span>
                  Registro eletrônico auditável: ao confirmar o aceite, o CortexKerme grava de forma
                  imutável a data/hora, o endereço IP, o navegador, a versão ({document.version}) e
                  o hash SHA-256 integral deste documento.
                </span>
              </div>
            </>
          )}
        </div>

        {/* Rodapé de ação */}
        <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2.5 border-t border-wise-border bg-wise-canvas px-5 py-3.5 sm:px-6">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] rounded-full border border-wise-border bg-white px-5 py-2 text-xs font-bold text-wise-ink hover:bg-wise-canvas transition"
          >
            Fechar
          </button>
          {onAccept && document && (
            <button
              type="button"
              onClick={() => {
                onAccept();
                onClose?.();
              }}
              className="min-h-[44px] inline-flex items-center justify-center gap-2 rounded-full bg-wise-lime px-6 py-2 text-xs font-extrabold text-wise-forest hover:bg-wise-lime-hover transition"
            >
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              Li e concordo com os termos
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
