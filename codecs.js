// ============================================================
// Meow Wave App — Códecs de importación/exportación
// ============================================================

// Carga dinámica de @audio/encode desde CDN (esm.sh)
let encoderModule = null;
async function getEncoder() {
  if (!encoderModule) {
    encoderModule = await import('https://esm.sh/@audio/encode@1.7.0');
  }
  return encoderModule.default;
}

// ============================================================
// Exportar AudioBuffer a distintos formatos
// ============================================================
export async function exportBuffer(audioBuffer, {
  format = 'wav',
  sampleRate = 44100,
  bitDepth = '16',
  bitrate = 192,
} = {}) {
  const encode = await getEncoder();

  // Resamplear si es necesario usando OfflineAudioContext
  let buf = audioBuffer;
  if (sampleRate !== audioBuffer.sampleRate) {
    buf = await resampleBuffer(audioBuffer, sampleRate);
  }

  // Canal data en Float32Array[]
  const channels = [];
  for (let ch = 0; ch < buf.numberOfChannels; ch++) {
    channels.push(new Float32Array(buf.getChannelData(ch)));
  }

  const options = {
    sampleRate,
    bitrate: bitrate * 1000,
  };

  // WAV: soporta 16, 24, 32 float
  if (format === 'wav') {
    options.bitDepth = bitDepth === '32f' ? 32 : parseInt(bitDepth);
    options.float = bitDepth === '32f';
    return encode.wav(channels, options);
  }

  // FLAC (lossless, 16/24 bits)
  if (format === 'flac') {
    options.bitDepth = bitDepth === '32f' ? 24 : parseInt(bitDepth);
    return encode.flac(channels, options);
  }

  // MP3 (lossy, bitrate en kbps)
  if (format === 'mp3') {
    return encode.mp3(channels, options);
  }

  // AAC en contenedor M4A
  if (format === 'aac') {
    return encode.mp4(channels, { ...options, codec: 'aac' });
  }

  // OGG Vorbis
  if (format === 'ogg') {
    return encode.ogg(channels, options);
  }

  throw new Error(`Formato no soportado: ${format}`);
}

// ============================================================
// Resamplear un AudioBuffer a otra frecuencia de muestreo
// ============================================================
async function resampleBuffer(buffer, targetSampleRate) {
  const ratio = targetSampleRate / buffer.sampleRate;
  const newLength = Math.ceil(buffer.length * ratio);
  const ctx = new OfflineAudioContext(
    buffer.numberOfChannels,
    newLength,
    targetSampleRate
  );
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.connect(ctx.destination);
  src.start();
  return ctx.startRendering();
}

// ============================================================
// Importar archivo de audio → AudioBuffer
// ============================================================
export async function importAudioFile(file) {
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  if (ctx.state === 'suspended') await ctx.resume();
  const arrayBuffer = await file.arrayBuffer();
  return ctx.decodeAudioData(arrayBuffer);
}
