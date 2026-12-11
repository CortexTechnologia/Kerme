import React, { useEffect, useRef, useState } from 'react';
import { Html5Qrcode } from 'html5-qrcode';
import { Camera, ImageUp, X } from 'lucide-react';

/**
 * Leitor de QR Code rápido usando câmera traseira (`environment`) via html5-qrcode.
 */
export default function QrScannerModal({
  open,
  title = 'Aponte para o QR Code do Cartão',
  subtitle = 'Posicione o QR Code no centro da câmera',
  onScan,
  onClose,
}) {
  const scannerRef = useRef(null);
  const hasScannedRef = useRef(false);
  const readerIdRef = useRef(`qr-reader-${Math.random().toString(36).slice(2, 9)}`);
  const [cameraError, setCameraError] = useState('');
  const [starting, setStarting] = useState(true);

  useEffect(() => {
    if (!open) return undefined;

    hasScannedRef.current = false;
    setCameraError('');
    setStarting(true);

    let isMounted = true;
    const html5QrCode = new Html5Qrcode(readerIdRef.current);
    scannerRef.current = html5QrCode;

    const handleDecoded = (decodedText) => {
      if (hasScannedRef.current || !decodedText) return;
      hasScannedRef.current = true;
      onScan(decodedText);
    };

    const config = {
      fps: 15,
      qrbox: { width: 240, height: 240 },
      aspectRatio: 1.0,
      disableFlip: false,
    };

    html5QrCode
      .start({ facingMode: 'environment' }, config, handleDecoded, () => {})
      .then(() => {
        if (isMounted) setStarting(false);
      })
      .catch(async () => {
        try {
          const devices = await Html5Qrcode.getCameras();
          if (devices && devices.length > 0) {
            await html5QrCode.start(devices[0].id, config, handleDecoded, () => {});
            if (isMounted) setStarting(false);
          } else if (isMounted) {
            setStarting(false);
            setCameraError('Nenhuma câmera detectada neste dispositivo.');
          }
        } catch (_err2) {
          if (isMounted) {
            setStarting(false);
            setCameraError(
              'Não foi possível acessar a câmera. Verifique a permissão do navegador (HTTPS) ou leia o QR por foto.'
            );
          }
        }
      });

    return () => {
      isMounted = false;
      if (scannerRef.current) {
        const instance = scannerRef.current;
        scannerRef.current = null;
        if (instance.isScanning) {
          instance
            .stop()
            .then(() => instance.clear())
            .catch(() => {});
        } else {
          try {
            instance.clear();
          } catch (_e) {
            // Ignorado
          }
        }
      }
    };
  }, [open, onScan]);

  const handleImageUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file || hasScannedRef.current) return;
    try {
      const tempId = `${readerIdRef.current}-file`;
      const fileScanner = new Html5Qrcode(tempId);
      const decodedText = await fileScanner.scanFile(file, false);
      fileScanner.clear();
      if (decodedText && !hasScannedRef.current) {
        hasScannedRef.current = true;
        onScan(decodedText);
      }
    } catch (_err) {
      setCameraError('Não foi possível identificar um QR Code válido na imagem selecionada.');
    }
  };

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-50 flex flex-col bg-wise-ink/95 text-white"
    >
      <div className="flex items-center justify-between px-4 py-3.5 border-b border-white/15 bg-wise-forest">
        <div className="flex items-center gap-2.5">
          <Camera className="h-5 w-5 text-wise-lime" aria-hidden="true" />
          <div>
            <h3 className="text-base font-extrabold leading-tight">{title}</h3>
            <p className="text-xs text-white/75">{subtitle}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="flex h-11 w-11 items-center justify-center rounded-full bg-white/10 text-white hover:bg-wise-lime hover:text-wise-forest transition"
          aria-label="Fechar leitor"
        >
          <X className="h-5 w-5" aria-hidden="true" />
        </button>
      </div>

      <div className="flex-1 flex flex-col items-center justify-center p-4">
        <div className="relative w-full max-w-sm overflow-hidden rounded-2xl border-2 border-wise-lime bg-black">
          <div id={readerIdRef.current} className="w-full min-h-[300px]" />
          <div id={`${readerIdRef.current}-file`} className="hidden" />
          {starting && (
            <div className="absolute inset-0 flex flex-col items-center justify-center bg-wise-ink text-sm text-white/80">
              <div className="h-8 w-8 animate-spin rounded-full border-4 border-wise-lime border-t-transparent mb-2.5" />
              Iniciando câmera traseira...
            </div>
          )}
        </div>

        {cameraError && (
          <div className="mt-4 max-w-sm rounded-xl bg-wise-danger text-white px-4 py-3 text-center text-xs font-semibold">
            {cameraError}
          </div>
        )}

        <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
          <label className="cursor-pointer inline-flex min-h-[44px] items-center gap-2 rounded-full bg-wise-lime px-5 py-2.5 text-xs font-extrabold text-wise-forest hover:bg-wise-lime-hover transition">
            <ImageUp className="h-4 w-4" aria-hidden="true" />
            Ler QR de Foto / Galeria
            <input
              type="file"
              accept="image/*"
              onChange={handleImageUpload}
              className="hidden"
            />
          </label>

          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] rounded-full border border-white/30 px-5 py-2.5 text-xs font-bold text-white hover:bg-white/10 transition"
          >
            Cancelar
          </button>
        </div>
      </div>
    </div>
  );
}
