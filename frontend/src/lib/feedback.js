/**
 * Feedback Sonoro via Web Audio API (zero dependência de arquivos MP3 externos)
 * + Feedback Tátil via navigator.vibrate.
 */

let sharedAudioCtx = null;

function getAudioContext() {
  if (typeof window === 'undefined') return null;
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedAudioCtx) {
    sharedAudioCtx = new AudioCtx();
  }
  if (sharedAudioCtx.state === 'suspended') {
    sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

/**
 * Deve ser chamado sincronamente no gesto de toque do operador (ex: ao abrir câmera)
 * para destravar o AudioContext em iOS Safari e Android Chrome.
 */
export function unlockAudioFeedback() {
  getAudioContext();
}

export function vibrateSuccess() {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(140);
    }
  } catch (_e) {
    // Ignorado em navegadores sem suporte a vibração
  }
}

export function vibrateError() {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate([220, 90, 240]);
    }
  } catch (_e) {
    // Ignorado
  }
}

/**
 * Bip agudo duplo de sucesso (claro e audível em ambiente ruidoso de quermesse).
 */
export function playSuccessFeedback() {
  vibrateSuccess();
  try {
    const ctx = getAudioContext();
    if (!ctx) return;

    const now = ctx.currentTime;

    // Nota 1: Lá5 (880 Hz) -> Nota 2: Mi6 (1318.5 Hz)
    const notes = [
      { freq: 880, start: now, duration: 0.09 },
      { freq: 1318.5, start: now + 0.1, duration: 0.16 },
    ];

    notes.forEach(({ freq, start, duration }) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, start);

      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.35, start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, start + duration);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start(start);
      osc.stop(start + duration + 0.01);
    });
  } catch (_e) {
    // Fallback silencioso caso o navegador bloqueie áudio
  }
}

/**
 * Som grave duplo de erro / saldo insuficiente / cartão bloqueado.
 */
export function playErrorFeedback() {
  vibrateError();
  try {
    const ctx = getAudioContext();
    if (!ctx) return;

    const now = ctx.currentTime;

    const pulses = [
      { freq: 175, start: now, duration: 0.16 },
      { freq: 130, start: now + 0.2, duration: 0.24 },
    ];

    pulses.forEach(({ freq, start, duration }) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, start);

      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.3, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, start + duration);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start(start);
      osc.stop(start + duration + 0.01);
    });
  } catch (_e) {
    // Fallback silencioso
  }
}
