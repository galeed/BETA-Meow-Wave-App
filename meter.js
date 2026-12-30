// ============================================================
// Meow Wave App — Medidor dB / LUFS y normalización
// Implementación ITU-R BS.1770-4 (K-weighting + gating)
// ============================================================

let sharedCtx = null;
function getCtx() {
  if (!sharedCtx) sharedCtx = new (window.AudioContext || window.webkitAudioContext)();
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

// ============================================================
// Medición de pico en dBFS
// ============================================================
export function measurePeakDb(buffer) {
  let peak = 0;
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const d = buffer.getChannelData(ch);
    for (let i = 0; i < d.length; i++) {
      const a = Math.abs(d[i]);
      if (a > peak) peak = a;
    }
  }
  return peak > 0 ? 20 * Math.log10(peak) : -Infinity;
}

// ============================================================
// Medición de RMS en dBFS
// ============================================================
export function measureRmsDb(buffer) {
  let sum = 0, n = 0;
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const d = buffer.getChannelData(ch);
    for (let i = 0; i < d.length; i++) {
      sum += d[i] * d[i];
      n++;
    }
  }
  if (n === 0) return -Infinity;
  const rms = Math.sqrt(sum / n);
  return rms > 0 ? 20 * Math.log10(rms) : -Infinity;
}

// ============================================================
// K-weighting (ITU-R BS.1770-4): high shelf + high-pass
// ============================================================
async function applyKWeighting(buffer) {
  const sr = buffer.sampleRate;
  const ctx = new OfflineAudioContext(buffer.numberOfChannels, buffer.length, sr);
  const src = ctx.createBufferSource();
  src.buffer = buffer;

  // Stage 1: high shelf (~1681 Hz, +4 dB)
  const shelf = ctx.createBiquadFilter();
  shelf.type = 'highshelf';
  shelf.frequency.value = 1681.974450955533;
  shelf.gain.value = 3.999843853973347;
  shelf.Q.value = 0.7071752369554196;

  // Stage 2: RLB high-pass (~38 Hz)
  const hpf = ctx.createBiquadFilter();
  hpf.type = 'highpass';
  hpf.frequency.value = 38.13547087602444;
  hpf.Q.value = 0.5003270373238773;

  src.connect(shelf).connect(hpf).connect(ctx.destination);
  src.start();
  return ctx.startRendering();
}

// ============================================================
// LUFS integrado (con gating absoluto + relativo)
// ============================================================
export async function measureIntegratedLufs(buffer) {
  const kw = await applyKWeighting(buffer);
  const sr = kw.sampleRate;
  const numCh = kw.numberOfChannels;

  const blockSize = Math.floor(0.4 * sr);
  const hopSize = Math.floor(0.1 * sr);
  const blockPowers = [];

  for (let start = 0; start + blockSize <= kw.length; start += hopSize) {
    let power = 0;
    for (let ch = 0; ch < numCh; ch++) {
      const d = kw.getChannelData(ch);
      let sum = 0;
      for (let i = start; i < start + blockSize; i++) sum += d[i] * d[i];
      power += sum / blockSize;
    }
    blockPowers.push(power);
  }

  // Audio muy corto: usar buffer completo
  if (blockPowers.length === 0) {
    let power = 0;
    for (let ch = 0; ch < numCh; ch++) {
      const d = kw.getChannelData(ch);
      let sum = 0;
      for (let i = 0; i < kw.length; i++) sum += d[i] * d[i];
      power += sum / kw.length;
    }
    return power > 0 ? -0.691 + 10 * Math.log10(power) : -Infinity;
  }

  // Gating absoluto: descartar bloques < -70 LUFS
  const absGateLin = Math.pow(10, (-70 + 0.691) / 10);
  const afterAbs = blockPowers.filter(p => p > absGateLin);
  if (afterAbs.length === 0) return -Infinity;

  // Gating relativo: descartar bloques < (media - 10 LU)
  const meanPower = afterAbs.reduce((a, b) => a + b, 0) / afterAbs.length;
  const relGateLin = meanPower * Math.pow(10, -10 / 10);
  const afterRel = afterAbs.filter(p => p > relGateLin);
  if (afterRel.length === 0) return -Infinity;

  const finalMean = afterRel.reduce((a, b) => a + b, 0) / afterRel.length;
  return -0.691 + 10 * Math.log10(finalMean);
}

// ============================================================
// Medición rápida para meter en tiempo real (sin K-weighting)
// ============================================================
export function measureShortTermLufs(buffer, startSample, windowSamples) {
  const end = Math.min(startSample + windowSamples, buffer.length);
  const len = Math.max(1, end - startSample);
  let power = 0;
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const d = buffer.getChannelData(ch);
    let sum = 0;
    for (let i = startSample; i < end; i++) sum += d[i] * d[i];
    power += sum / len;
  }
  return power > 0 ? -0.691 + 10 * Math.log10(power) : -Infinity;
}

// ============================================================
// Normalizar a pico objetivo (dBFS)
// ============================================================
export function normalizeToDb(buffer, targetDb = -1) {
  const peakDb = measurePeakDb(buffer);
  if (peakDb === -Infinity) return cloneBuffer(buffer);
  const gainDb = targetDb - peakDb;
  const gain = Math.pow(10, gainDb / 20);
  const ctx = getCtx();
  const out = ctx.createBuffer(buffer.numberOfChannels, buffer.length, buffer.sampleRate);
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const src = buffer.getChannelData(ch);
    const dst = out.getChannelData(ch);
    for (let i = 0; i < src.length; i++) dst[i] = src[i] * gain;
  }
  return out;
}

// ============================================================
// Normalizar a LUFS objetivo
// ============================================================
export async function normalizeToLufs(buffer, targetLufs = -14) {
  const currentLufs = await measureIntegratedLufs(buffer);
  if (currentLufs === -Infinity) return cloneBuffer(buffer);
  const gainDb = targetLufs - currentLufs;
  const gain = Math.pow(10, gainDb / 20);
  const ctx = getCtx();
  const out = ctx.createBuffer(buffer.numberOfChannels, buffer.length, buffer.sampleRate);
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const src = buffer.getChannelData(ch);
    const dst = out.getChannelData(ch);
    for (let i = 0; i < src.length; i++) dst[i] = src[i] * gain;
  }
  return out;
}

// ============================================================
// Formateo
// ============================================================
export function formatDb(db) {
  if (!isFinite(db)) return '-∞ dB';
  return db.toFixed(2) + ' dB';
}

export function formatLufs(lufs) {
  if (!isFinite(lufs)) return '-∞ LUFS';
  return lufs.toFixed(2) + ' LUFS';
}
