// advanced.js — Reverb por convolución, distorsiones y Creación de originales

let sharedCtx = null;
function getCtx() {
  if (!sharedCtx) sharedCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (sharedCtx.state === 'suspended') sharedCtx.resume();
  return sharedCtx;
}

// ============================================================
// GENERADOR DE IMPULSOS SINTÉTICOS
// ============================================================
export function generateImpulseResponse(ctx, {
  duration = 2.0,     // segundos
  decay = 3.0,        // factor de decaimiento
  preDelay = 0.02,    // segundos
  brightness = 0.5,   // 0 = oscuro, 1 = brillante
} = {}) {
  const sr = ctx.sampleRate;
  const length = Math.floor(sr * duration);
  const preDelaySamples = Math.floor(sr * preDelay);
  const buffer = ctx.createBuffer(2, length, sr);

  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      if (i < preDelaySamples) { data[i] = 0; continue; }
      const t = (i - preDelaySamples) / sr;
      const envelope = Math.exp(-t * decay);
      // Ruido blanco filtrado según "brightness"
      let noise = Math.random() * 2 - 1;
      if (brightness < 0.5) {
        // Suavizado para sonidos más oscuros
        noise = (noise + (data[i - 1] || 0)) * 0.5;
      }
      data[i] = noise * envelope;
    }
  }
  return buffer;
}

// ============================================================
// REVERB POR CONVOLUCIÓN
// ============================================================
export async function convolutionReverb(buffer, {
  room = 'hall',      // hall | room | plate | cathedral | custom
  decay = 3.0,
  preDelay = 0.02,
  brightness = 0.5,
  mix = 0.35,         // 0 = seco, 1 = solo reverb
  impulseFile = null, // AudioBuffer opcional si room === 'custom'
} = {}) {
  const ctx = getCtx();

  // 1. Obtener impulso
  let impulse;
  if (room === 'custom' && impulseFile) {
    impulse = impulseFile;
  } else {
    const presets = {
      room:      { duration: 0.6, decay: 6.0, preDelay: 0.005, brightness: 0.6 },
      plate:     { duration: 1.4, decay: 4.5, preDelay: 0.010, brightness: 0.8 },
      hall:      { duration: 2.2, decay: 3.0, preDelay: 0.020, brightness: 0.5 },
      cathedral: { duration: 3.5, decay: 2.0, preDelay: 0.040, brightness: 0.35 },
    };
    const preset = presets[room] || presets.hall;
    impulse = generateImpulseResponse(ctx, {
      ...preset,
      decay: decay ?? preset.decay,
      preDelay: preDelay ?? preset.preDelay,
      brightness: brightness ?? preset.brightness,
    });
  }

  // 2. Render offline con ConvolverNode
  const offline = new OfflineAudioContext(
    buffer.numberOfChannels,
    buffer.length,
    buffer.sampleRate
  );
  const source = offline.createBufferSource();
  source.buffer = buffer;

  const convolver = offline.createConvolver();
  convolver.buffer = impulse;
  convolver.normalize = true;

  const dryGain = offline.createGain();
  dryGain.gain.value = 1 - mix;
  const wetGain = offline.createGain();
  wetGain.gain.value = mix;

  source.connect(dryGain).connect(offline.destination);
  source.connect(convolver).connect(wetGain).connect(offline.destination);
  source.start();

  return offline.startRendering();
}
