// ============================================================
// Meow Wave App — Efectos de audio (procesamiento sobre AudioBuffer)
// Cada función recibe (audioBuffer, params) y devuelve un nuevo AudioBuffer
// o modifica in-place según el caso.
// ============================================================

let sharedCtx = null;
function getCtx() {
  if (!sharedCtx) sharedCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (sharedCtx.state === 'suspended') sharedCtx.resume();
  return sharedCtx;
}

function cloneBuffer(buffer) {
  const ctx = getCtx();
  const out = ctx.createBuffer(buffer.numberOfChannels, buffer.length, buffer.sampleRate);
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    out.getChannelData(ch).set(buffer.getChannelData(ch));
  }
  return out;
}

// ---------- Utilidades ----------
function peakOf(buffer) {
  let peak = 0;
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const d = buffer.getChannelData(ch);
    for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > peak) peak = a; }
  }
  return peak;
}

function rmsOf(buffer) {
  let sum = 0, n = 0;
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const d = buffer.getChannelData(ch);
    for (let i = 0; i < d.length; i++) { sum += d[i] * d[i]; n++; }
  }
  return Math.sqrt(sum / Math.max(n, 1));
}

// ============================================================
// 1. DOPPLER — Simula efecto Doppler (cambio de tono gradual)
// ============================================================
export function doppler(buffer, { rate = 1.5, depth = 0.3 } = {}) {
  const ctx = getCtx();
  const out = ctx.createBuffer(buffer.numberOfChannels, buffer.length, buffer.sampleRate);
  const sr = buffer.sampleRate;

  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const src = buffer.getChannelData(ch);
    const dst = out.getChannelData(ch);
    for (let i = 0; i < src.length; i++) {
      // Variación de velocidad de lectura basada en LFO
      const lfo = Math.sin((2 * Math.PI * rate * i) / sr) * depth;
      const readPos = i * (1 + lfo);
      const idx = Math.floor(readPos);
      const frac = readPos - idx;
      const s0 = src[idx] ?? 0;
      const s1 = src[idx + 1] ?? 0;
      dst[i] = s0 + (s1 - s0) * frac;
    }
  }
  return out;
}

// ============================================================
// 2. DYNAMICS — Compresor/Expansor básico (procesado en el dominio del tiempo)
// ============================================================
export function dynamics(buffer, { threshold = -24, ratio = 4, attack = 0.01, release = 0.1 } = {}) {
  const out = cloneBuffer(buffer);
  const sr = buffer.sampleRate;
  const threshLin = Math.pow(10, threshold / 20);
  const attackCoef = Math.exp(-1 / (attack * sr));
  const releaseCoef = Math.exp(-1 / (release * sr));
  let env = 0;

  for (let ch = 0; ch < out.numberOfChannels; ch++) {
    const d = out.getChannelData(ch);
    for (let i = 0; i < d.length; i++) {
      const abs = Math.abs(d[i]);
      env = abs > env ? attackCoef * env + (1 - attackCoef) * abs
                      : releaseCoef * env + (1 - releaseCoef) * abs;
      let gain = 1;
      if (env > threshLin) {
        const over = env / threshLin;
        gain = Math.pow(over, 1 / ratio - 1);
      }
      d[i] *= gain;
    }
  }
  return out;
}

// ============================================================
// 3. ECHO — Eco con retardo y retroalimentación
// ============================================================
export function echo(buffer, { delayTime = 0.25, feedback = 0.4, mix = 0.5 } = {}) {
  const out = cloneBuffer(buffer);
  const sr = buffer.sampleRate;
  const delaySamples = Math.floor(delayTime * sr);

  for (let ch = 0; ch < out.numberOfChannels; ch++) {
    const d = out.getChannelData(ch);
    for (let i = delaySamples; i < d.length; i++) {
      d[i] += d[i - delaySamples] * feedback * mix;
    }
  }
  return out;
}

// ============================================================
// 4. COMPRESOR / EXPANSOR (versión con más control)
// ============================================================
export function compressorExpander(buffer, { mode = 'compress', threshold = -20, ratio = 4, makeup = 0 } = {}) {
  const out = cloneBuffer(buffer);
  const threshLin = Math.pow(10, threshold / 20);
  const makeupLin = Math.pow(10, makeup / 20);

  for (let ch = 0; ch < out.numberOfChannels; ch++) {
    const d = out.getChannelData(ch);
    for (let i = 0; i < d.length; i++) {
      const abs = Math.abs(d[i]);
      let gain = 1;
      if (mode === 'compress' && abs > threshLin) {
        const over = abs / threshLin;
        gain = Math.pow(over, 1 / ratio - 1);
      } else if (mode === 'expand' && abs < threshLin && threshLin > 0) {
        const under = abs / threshLin;
        gain = Math.pow(under, ratio - 1);
      }
      d[i] *= gain * makeupLin;
    }
  }
  return out;
}

// ============================================================
// 5. FILTROS: Auto offset removal, bandpass/stop, low/highpass, parametric EQ
// ============================================================
export function autoOffsetRemoval(buffer) {
  const out = cloneBuffer(buffer);
  for (let ch = 0; ch < out.numberOfChannels; ch++) {
    const d = out.getChannelData(ch);
    let mean = 0;
    for (let i = 0; i < d.length; i++) mean += d[i];
    mean /= d.length;
    for (let i = 0; i < d.length; i++) d[i] -= mean;
  }
  return out;
}

export function biquadFilter(buffer, { type = 'lowpass', frequency = 1000, Q = 1, gain = 0 } = {}) {
  const ctx = getCtx();
  const out = ctx.createBuffer(buffer.numberOfChannels, buffer.length, buffer.sampleRate);
  const filter = ctx.createBiquadFilter();
  filter.type = type; // lowpass, highpass, bandpass, notch, etc.
  filter.frequency.value = frequency;
  filter.Q.value = Q;
  if (type === 'peaking' || type === 'lowshelf' || type === 'highshelf') filter.gain.value = gain;

  // Render offline con OfflineAudioContext para aplicar el filtro
  return renderWithNode(buffer, filter);
}

export function bandpassStop(buffer, { frequency = 1000, Q = 1, stop = false } = {}) {
  return biquadFilter(buffer, { type: stop ? 'notch' : 'bandpass', frequency, Q });
}

export function lowHighPass(buffer, { frequency = 200, type = 'highpass' } = {}) {
  return biquadFilter(buffer, { type, frequency, Q: 0.707 });
}

export function parametricEQ(buffer, { lowGain = 0, midGain = 0, midFreq = 1000, highGain = 0 } = {}) {
  const ctx = getCtx();
  const out = ctx.createBuffer(buffer.numberOfChannels, buffer.length, buffer.sampleRate);
  const low = ctx.createBiquadFilter(); low.type = 'lowshelf'; low.frequency.value = 200; low.gain.value = lowGain;
  const mid = ctx.createBiquadFilter(); mid.type = 'peaking'; mid.frequency.value = midFreq; mid.Q.value = 1; mid.gain.value = midGain;
  const high = ctx.createBiquadFilter(); high.type = 'highshelf'; high.frequency.value = 4000; high.gain.value = highGain;
  // Cadena: source -> low -> mid -> high -> destination
  return renderChain(buffer, [low, mid, high]);
}

// ============================================================
// 6. NOISE GATE / NOISE REDUCTION / SILENCE REDUCTION
// ============================================================
export function noiseGate(buffer, { threshold = -40, attack = 0.005, release = 0.1 } = {}) {
  const out = cloneBuffer(buffer);
  const sr = buffer.sampleRate;
  const threshLin = Math.pow(10, threshold / 20);
  const attackCoef = Math.exp(-1 / (attack * sr));
  const releaseCoef = Math.exp(-1 / (release * sr));
  let env = 0;

  for (let ch = 0; ch < out.numberOfChannels; ch++) {
    const d = out.getChannelData(ch);
    for (let i = 0; i < d.length; i++) {
      const abs = Math.abs(d[i]);
      env = abs > env ? attackCoef * env + (1 - attackCoef) * abs
                      : releaseCoef * env + (1 - releaseCoef) * abs;
      d[i] *= env > threshLin ? 1 : 0;
    }
  }
  return out;
}

export function noiseReduction(buffer, { reduction = 0.5 } = {}) {
  const out = cloneBuffer(buffer);
  // Reducción simple: atenuar muestras por debajo de un umbral adaptativo
  const rms = rmsOf(buffer);
  const thresh = rms * (1 - reduction) * 0.5;
  for (let ch = 0; ch < out.numberOfChannels; ch++) {
    const d = out.getChannelData(ch);
    for (let i = 0; i < d.length; i++) {
      if (Math.abs(d[i]) < thresh) d[i] *= reduction;
    }
  }
  return out;
}

export function silenceReduction(buffer, { threshold = -50 } = {}) {
  const out = cloneBuffer(buffer);
  const threshLin = Math.pow(10, threshold / 20);
  for (let ch = 0; ch < out.numberOfChannels; ch++) {
    const d = out.getChannelData(ch);
    for (let i = 0; i < d.length; i++) {
      if (Math.abs(d[i]) < threshLin) d[i] = 0;
    }
  }
  return out;
}

// ============================================================
// 7. POP / CLICK, SMOOTHER
// ============================================================
export function popClickRemoval(buffer) {
  const out = cloneBuffer(buffer);
  for (let ch = 0; ch < out.numberOfChannels; ch++) {
    const d = out.getChannelData(ch);
    for (let i = 1; i < d.length - 1; i++) {
      // Media móvil de 3 puntos para suavizar transitorios
      d[i] = (d[i - 1] + d[i] + d[i + 1]) / 3;
    }
  }
  return out;
}

export function smoother(buffer, { amount = 0.5 } = {}) {
  const out = cloneBuffer(buffer);
  for (let ch = 0; ch < out.numberOfChannels; ch++) {
    const d = out.getChannelData(ch);
    const alpha = 1 - amount;
    let prev = d[0] || 0;
    for (let i = 1; i < d.length; i++) {
      prev = alpha * d[i] + (1 - alpha) * prev;
      d[i] = prev;
    }
  }
  return out;
}

// ============================================================
// 8. SPECTRUM FILTER (aproximación con paso-banda)
// ============================================================
export function spectrumFilter(buffer, { frequency = 1000, Q = 2 } = {}) {
  return biquadFilter(buffer, { type: 'bandpass', frequency, Q });
}

// ============================================================
// 9. FLANGER (Delay modulado con LFO)
// ============================================================
export function flanger(buffer, { delay = 0.003, depth = 0.002, rate = 0.5, feedback = 0.5 } = {}) {
  const out = cloneBuffer(buffer);
  const sr = buffer.sampleRate;
  const baseDelay = Math.floor(delay * sr);
  const depthSamples = Math.floor(depth * sr);

  for (let ch = 0; ch < out.numberOfChannels; ch++) {
    const d = out.getChannelData(ch);
    const copy = new Float32Array(d);
    for (let i = 0; i < d.length; i++) {
      const lfo = Math.sin((2 * Math.PI * rate * i) / sr);
      const modDelay = baseDelay + Math.floor(depthSamples * lfo);
      const idx = i - modDelay;
      if (idx >= 0) {
        d[i] = copy[i] + copy[idx] * feedback;
      }
    }
  }
  return out;
}

// ============================================================
// 10. FREQUENCY BLEND — Mezcla creativa de canales
// ============================================================
export function frequencyBlend(buffer, { amount = 0.5 } = {}) {
  const ctx = getCtx();
  const out = ctx.createBuffer(buffer.numberOfChannels, buffer.length, buffer.sampleRate);
  if (buffer.numberOfChannels < 2) return cloneBuffer(buffer);
  const L = buffer.getChannelData(0);
  const R = buffer.getChannelData(1);
  const outL = out.getChannelData(0);
  const outR = out.getChannelData(1);
  for (let i = 0; i < L.length; i++) {
    outL[i] = L[i] * amount + R[i] * (1 - amount);
    outR[i] = R[i] * amount + L[i] * (1 - amount);
  }
  return out;
}

// ============================================================
// 11. ESTÉREO: Channel Mixer, MaxMatch, Pan, Reduce Vocals, Stereo Center
// ============================================================
export function channelMixer(buffer, { leftGain = 1, rightGain = 1 } = {}) {
  const out = cloneBuffer(buffer);
  if (out.numberOfChannels < 2) return out;
  const L = out.getChannelData(0);
  const R = out.getChannelData(1);
  for (let i = 0; i < L.length; i++) {
    L[i] *= leftGain;
    R[i] *= rightGain;
  }
  return out;
}

export function maxMatch(buffer) {
  const out = cloneBuffer(buffer);
  const peak = peakOf(out);
  if (peak === 0) return out;
  const gain = 1 / peak;
  for (let ch = 0; ch < out.numberOfChannels; ch++) {
    const d = out.getChannelData(ch);
    for (let i = 0; i < d.length; i++) d[i] *= gain;
  }
  return out;
}

export function pan(buffer, { pan = 0 } = {}) {
  const out = cloneBuffer(buffer);
  if (out.numberOfChannels < 2) return out;
  const L = out.getChannelData(0);
  const R = out.getChannelData(1);
  const leftGain = pan <= 0 ? 1 : 1 - pan;
  const rightGain = pan >= 0 ? 1 : 1 + pan;
  for (let i = 0; i < L.length; i++) {
    L[i] *= leftGain;
    R[i] *= rightGain;
  }
  return out;
}

export function reduceVocals(buffer) {
  const out = cloneBuffer(buffer);
  if (out.numberOfChannels < 2) return out;
  const L = out.getChannelData(0);
  const R = out.getChannelData(1);
  // Cancelación de fase: (L - R) elimina contenido centrado (voces)
  for (let i = 0; i < L.length; i++) {
    const mid = (L[i] + R[i]) * 0.5;
    L[i] = L[i] - mid;
    R[i] = R[i] - mid;
  }
  return out;
}

export function stereoCenter(buffer) {
  const out = cloneBuffer(buffer);
  if (out.numberOfChannels < 2) return out;
  const L = out.getChannelData(0);
  const R = out.getChannelData(1);
  for (let i = 0; i < L.length; i++) {
    const mid = (L[i] + R[i]) * 0.5;
    L[i] = mid;
    R[i] = mid;
  }
  return out;
}

// ============================================================
// 12. VOLUMEN: Auto Gain, Change Volume, Fade In/Out, Match Volume, Loudness,
//     Maximize (Normalize), Shape Volume
// ============================================================
export function autoGain(buffer, { targetPeak = 0.9 } = {}) {
  const peak = peakOf(buffer);
  if (peak === 0) return cloneBuffer(buffer);
  const gain = targetPeak / peak;
  const out = cloneBuffer(buffer);
  for (let ch = 0; ch < out.numberOfChannels; ch++) {
    const d = out.getChannelData(ch);
    for (let i = 0; i < d.length; i++) d[i] *= gain;
  }
  return out;
}

export function changeVolume(buffer, { gainDb = 0 } = {}) {
  const out = cloneBuffer(buffer);
  const gain = Math.pow(10, gainDb / 20);
  for (let ch = 0; ch < out.numberOfChannels; ch++) {
    const d = out.getChannelData(ch);
    for (let i = 0; i < d.length; i++) d[i] *= gain;
  }
  return out;
}

export function fadeIn(buffer, { duration = 1 } = {}) {
  const out = cloneBuffer(buffer);
  const sr = buffer.sampleRate;
  const len = Math.min(Math.floor(duration * sr), out.length);
  for (let ch = 0; ch < out.numberOfChannels; ch++) {
    const d = out.getChannelData(ch);
    for (let i = 0; i < len; i++) d[i] *= i / len;
  }
  return out;
}

export function fadeOut(buffer, { duration = 1 } = {}) {
  const out = cloneBuffer(buffer);
  const sr = buffer.sampleRate;
  const len = Math.min(Math.floor(duration * sr), out.length);
  for (let ch = 0; ch < out.numberOfChannels; ch++) {
    const d = out.getChannelData(ch);
    for (let i = 0; i < len; i++) d[d.length - 1 - i] *= i / len;
  }
  return out;
}

export function matchVolume(buffer, { targetRms = 0.1 } = {}) {
  const rms = rmsOf(buffer);
  if (rms === 0) return cloneBuffer(buffer);
  const gain = targetRms / rms;
  const out = cloneBuffer(buffer);
  for (let ch = 0; ch < out.numberOfChannels; ch++) {
    const d = out.getChannelData(ch);
    for (let i = 0; i < d.length; i++) d[i] *= gain;
  }
  return out;
}

export function loudness(buffer, { targetLufs = -14 } = {}) {
  // Aproximación simple: normalizar por RMS y ajustar a un nivel objetivo
  const rms = rmsOf(buffer);
  if (rms === 0) return cloneBuffer(buffer);
  const targetRms = Math.pow(10, targetLufs / 20);
  const gain = targetRms / rms;
  const out = cloneBuffer(buffer);
  for (let ch = 0; ch < out.numberOfChannels; ch++) {
    const d = out.getChannelData(ch);
    for (let i = 0; i < d.length; i++) d[i] *= gain;
  }
  return out;
}

export function maximizeVolume(buffer, { targetPeak = 1.0 } = {}) {
  return autoGain(buffer, { targetPeak });
}

export function shapeVolume(buffer, { curve = 'linear', amount = 1 } = {}) {
  const out = cloneBuffer(buffer);
  for (let ch = 0; ch < out.numberOfChannels; ch++) {
    const d = out.getChannelData(ch);
    for (let i = 0; i < d.length; i++) {
      const t = i / d.length;
      let env;
      if (curve === 'linear') env = 1 - t;
      else if (curve === 'exponential') env = Math.exp(-4 * t);
      else if (curve === 'logarithmic') env = 1 - Math.log10(1 + 9 * t);
      else env = 1;
      d[i] *= 1 - amount + env * amount;
    }
  }
  return out;
}

// ============================================================
// Helpers de renderizado offline
// ============================================================
async function renderWithNode(buffer, node) {
  const ctx = new OfflineAudioContext(
    buffer.numberOfChannels,
    buffer.length,
    buffer.sampleRate
  );
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  const clonedNode = cloneNode(ctx, node);
  src.connect(clonedNode);
  clonedNode.connect(ctx.destination);
  src.start();
  return ctx.startRendering();
}

async function renderChain(buffer, nodes) {
  const ctx = new OfflineAudioContext(
    buffer.numberOfChannels,
    buffer.length,
    buffer.sampleRate
  );
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  let last = src;
  for (const node of nodes) {
    const cloned = cloneNode(ctx, node);
    last.connect(cloned);
    last = cloned;
  }
  last.connect(ctx.destination);
  src.start();
  return ctx.startRendering();
}

function cloneNode(ctx, node) {
  const n = ctx.createBiquadFilter();
  n.type = node.type;
  n.frequency.value = node.frequency.value;
  n.Q.value = node.Q.value;
  if (node.gain) n.gain.value = node.gain.value;
  return n;
}
