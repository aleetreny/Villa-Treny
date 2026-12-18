/** Opt-in Web Audio micro-sound synthesizer for Villa Treny.
 * Pure procedural tones (zero external files, zero network requests).
 * Strictly off by default and always silent under prefers-reduced-motion. */

const STORAGE_KEY = 'villa-treny:sound';

type AudioContextCtor = typeof AudioContext;
type WindowWithWebkitAudio = Window & { webkitAudioContext?: AudioContextCtor };

let memoryEnabled: boolean | null = null;
let sharedContext: AudioContext | null = null;

function readStoredPreference(): boolean {
  if (typeof window === 'undefined') return memoryEnabled ?? false;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === '1' || raw === 'true') return true;
    if (raw === '0' || raw === 'false') return false;
    return memoryEnabled ?? false;
  } catch {
    return memoryEnabled ?? false;
  }
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (sharedContext && sharedContext.state !== 'closed') return sharedContext;
  const Ctor = window.AudioContext ?? (window as WindowWithWebkitAudio).webkitAudioContext;
  if (typeof Ctor !== 'function') return null;
  try {
    sharedContext = new Ctor();
    return sharedContext;
  } catch {
    return null;
  }
}

function withContext(play: (ctx: AudioContext, now: number) => void): void {
  if (!isSoundEnabled() || prefersReducedMotion()) return;
  const ctx = getAudioContext();
  if (!ctx) return;
  const run = () => {
    try {
      play(ctx, ctx.currentTime);
    } catch {
      // Optional audio feedback must never interrupt UI actions.
    }
  };
  if (ctx.state === 'suspended') {
    void ctx.resume().then(run).catch(() => {});
    return;
  }
  run();
}

function tone(
  ctx: AudioContext,
  options: {
    type: OscillatorType;
    startFreq: number;
    endFreq?: number;
    startTime: number;
    duration: number;
    gain: number;
    filterFreq?: number;
  },
): void {
  const { type, startFreq, endFreq, startTime, duration, gain: peakGain, filterFreq } = options;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(startFreq, startTime);
  if (endFreq !== undefined && endFreq !== startFreq) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), startTime + duration);
  }
  const attack = Math.min(0.004, duration * 0.2);
  gain.gain.setValueAtTime(0.0001, startTime);
  gain.gain.linearRampToValueAtTime(peakGain, startTime + attack);
  gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

  let tail: AudioNode = osc;
  let filter: BiquadFilterNode | null = null;
  if (filterFreq !== undefined) {
    filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(filterFreq, startTime);
    tail.connect(filter);
    tail = filter;
  }
  tail.connect(gain);
  gain.connect(ctx.destination);

  osc.onended = () => {
    osc.disconnect();
    filter?.disconnect();
    gain.disconnect();
  };
  osc.start(startTime);
  osc.stop(startTime + duration + 0.01);
}

export function isSoundEnabled(): boolean {
  return readStoredPreference();
}

export function setSoundEnabled(enabled: boolean): boolean {
  const next = Boolean(enabled);
  memoryEnabled = next;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STORAGE_KEY, next ? '1' : '0');
    } catch {
      // Fall back to in-memory preference when storage is unavailable.
    }
  }
  return next;
}

/** Crisp, subtle brass metallic ping — brighter for heads, deeper for tails. */
export function playCoinFlip(result: 'heads' | 'tails'): void {
  withContext((ctx, now) => {
    const base = result === 'heads' ? 1180 : 820;
    const overtone = base * 2.76;
    tone(ctx, { type: 'sine', startFreq: base, endFreq: base * 0.992, startTime: now, duration: 0.16, gain: 0.055 });
    tone(ctx, { type: 'triangle', startFreq: overtone, endFreq: overtone * 0.985, startTime: now, duration: 0.085, gain: 0.02 });
  });
}

/** Quiet tactile wood/slate click for votes and selections. */
export function playVote(): void {
  withContext((ctx, now) => {
    tone(ctx, { type: 'triangle', startFreq: 310, endFreq: 125, startTime: now, duration: 0.036, gain: 0.055, filterFreq: 900 });
    tone(ctx, { type: 'sine', startFreq: 760, endFreq: 420, startTime: now, duration: 0.014, gain: 0.02 });
  });
}

/** Warm two-note brass chime on a correct deduction; muted low wood knock otherwise. */
export function playReveal(correct: boolean): void {
  withContext((ctx, now) => {
    if (correct) {
      tone(ctx, { type: 'triangle', startFreq: 587.33, startTime: now, duration: 0.18, gain: 0.055, filterFreq: 2400 });
      tone(ctx, { type: 'sine', startFreq: 1174.66, startTime: now, duration: 0.12, gain: 0.018 });
      tone(ctx, { type: 'triangle', startFreq: 880, startTime: now + 0.095, duration: 0.24, gain: 0.06, filterFreq: 2800 });
      tone(ctx, { type: 'sine', startFreq: 1760, startTime: now + 0.095, duration: 0.16, gain: 0.02 });
      return;
    }
    tone(ctx, { type: 'triangle', startFreq: 215, endFreq: 105, startTime: now, duration: 0.07, gain: 0.06, filterFreq: 440 });
    tone(ctx, { type: 'sine', startFreq: 145, endFreq: 92, startTime: now + 0.065, duration: 0.085, gain: 0.045, filterFreq: 360 });
  });
}

/** Very quiet mechanical tick for debate turn step-through. */
export function playTurnStep(): void {
  withContext((ctx, now) => {
    tone(ctx, { type: 'triangle', startFreq: 680, endFreq: 260, startTime: now, duration: 0.018, gain: 0.03, filterFreq: 1400 });
  });
}
