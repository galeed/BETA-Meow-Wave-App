// ============================================================
// Meow Wave App — Códecs de importación/exportación
// WAV (16/24/32f), FLAC (16/24), MP3, AAC (M4A), OGG
// Frecuencias soportadas: 44.1 kHz y 48 kHz (con resampleo)
// ============================================================

// ============================================================
// Carga dinámica de @audio/encode desde CDN (esm.sh)
// Se cachea el módulo para no reimportarlo en cada exportación
// ============================================================
let encoderModule = null;
let encoderLoadingPromise = null;

async function getEncoder() {
  if (encoderModule) return encoderModule;
  if (encoderLoadingPromise) return encoderLoadingPromise;

  encoderLoadingPromise = (async () => {
    try {
      const mod = await import('https://esm.sh/@audio/encode@1.7.0');
      encoderModule = mod.default || mod;
      return encoderModule;
    } catch (err) {
      encoderLoadingPromise = null;
      throw new Error(
        'No se pudo cargar el motor de codificación (@audio/encode). ' +
        'Verifica tu conexión a internet o recarga la página. ' +
        'Detalle: ' + err.message
      );
    }
  })();

  return encoderLoadingPromise;
}

// ============================================================
// EXPORTAR: AudioBuffer → formato destino (Uint8Array)
// ============================================================
export async function exportBuffer(audioBuffer, {
  format = 'wav',
  sampleRate = 44100,
  bitDepth = '16',      // '16' | '24' | '32f'
  bitrate = 192,        // kbps, solo para formatos lossy
} = {}) {
  if (!audioBuffer) throw new Error('No hay audio para exportar');

  const encode = await getEncoder();

  // 1. Resamplear si la frecuencia objetivo difiere de la del buffer
  let buf = audioBuffer;
  if (sampleRate !== audioBuffer.sampleRate) {
    buf = await resampleBuffer(audioBuffer, sampleRate);
  }

  // 2. Extraer canales como Float32Array (formato esperado por @audio/encode)
  const channels = [];
  for (let ch = 0; ch < buf.numberOfChannels; ch++) {
    channels.push(new Float32Array(buf.getChannelData(ch)));
  }

  // 3. Preparar opciones base
  const options = {
    sampleRate,
    bitrate: bitrate * 1000,
  };

  // 4. Despachar según formato
  switch (format) {

    // ----- WAV: 16 / 24 / 32 float -----
    case 'wav': {
      const isFloat = bitDepth === '32f';
      options.bitDepth = isFloat ? 32 : parseInt(bitDepth, 10);
      options.float = isFloat;
      return encode.wav(channels, options);
    }

    // ----- FLAC: 16 / 24 (lossless) -----
    case 'flac': {
      options.bitDepth = bitDepth === '32f' ? 24 : parseInt(bitDepth, 10);
      return encode.flac(channels, options);
    }

    // ----- MP3: lossy, bitrate en kbps -----
    case 'mp3': {
      return encode.mp3(channels, options);
    }

    // ----- AAC en contenedor M4A -----
    case 'aac': {
      return encode.mp4(channels, { ...options, codec: 'aac' });
    }

    // ----- OGG Vorbis -----
    case 'ogg': {
      return encode.ogg(channels, options);
    }

    default:
      throw new Error(`Formato no soportado: ${format}`);
  }
}

// ============================================================
// RESAMPLEO: AudioBuffer → AudioBuffer a otra frecuencia
// Usa OfflineAudioContext, que aplica un resampleo de alta calidad
// ============================================================
export async function resampleBuffer(buffer, targetSampleRate) {
  if (targetSampleRate === buffer.sampleRate) return buffer;

  const ratio = targetSampleRate / buffer.sampleRate;
  const newLength = Math.ceil(buffer.length * ratio);

  const ctx = new OfflineAudioContext(
    buffer.numberOfChannels,
    newLength,
    targetSampleRate
  );

  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.connect(ctx.destination);
  source.start();

  return ctx.startRendering();
}

// ============================================================
// IMPORTAR: File → AudioBuffer
// - Reutiliza el AudioContext compartido (evita el límite de ~6
//   contextos concurrentes que causaba fallos de importación)
// - Fallback con contexto fresco si el compartido falla
// - Timeout de seguridad para archivos muy grandes
// ============================================================
export async function importAudioFile(file, sharedCtx = null) {
  if (!file) throw new Error('No se proporcionó archivo');

  // Obtener contexto (compartido o nuevo)
  const ctx = sharedCtx || new (window.AudioContext || window.webkitAudioContext)();

  // Asegurar que el contexto esté activo
  if (ctx.state === 'suspended') {
    try {
      await ctx.resume();
    } catch (e) {
      console.warn('No se pudo resumir el AudioContext:', e);
    }
  }

  // Leer el archivo completo
  let arrayBuffer;
  try {
    arrayBuffer = await file.arrayBuffer();
  } catch (err) {
    throw new Error(
      `No se pudo leer "${file.name}". ` +
      `Verifica que el archivo sea accesible y no esté corrupto. (${err.message})`
    );
  }

  // Validación básica de tamaño
  if (arrayBuffer.byteLength === 0) {
    throw new Error(`El archivo "${file.name}" está vacío.`);
  }

  // Validación de tamaño máximo razonable (500 MB)
  const MAX_SIZE = 500 * 1024 * 1024;
  if (arrayBuffer.byteLength > MAX_SIZE) {
    throw new Error(
      `El archivo "${file.name}" es demasiado grande (>${MAX_SIZE / 1024 / 1024} MB).`
    );
  }

  // Intento 1: decodificar en el contexto compartido
  try {
    const buffer = await decodeWithTimeout(ctx, arrayBuffer.slice(0), 60000);
    if (buffer && buffer.length > 0) return buffer;
  } catch (err) {
    console.warn('Decode falló en contexto compartido:', err);
  }

  // Intento 2: contexto fresco (algunos navegadores fallan en el primero,
  // p.ej. Safari tras varias decodificaciones o archivos en formatos raros)
  try {
    const fresh = new (window.AudioContext || window.webkitAudioContext)();
    if (fresh.state === 'suspended') {
      try { await fresh.resume(); } catch (_) {}
    }
    const buffer = await decodeWithTimeout(fresh, arrayBuffer.slice(0), 60000);
    if (buffer && buffer.length > 0) {
      // Cerrar el contexto fresco (buena práctica)
      try { fresh.close(); } catch (_) {}
      return buffer;
    }
  } catch (err) {
    console.warn('Decode falló en contexto fresco:', err);
  }

  // Si ambos fallan, lanzar error informativo
  throw new Error(
    `No se pudo decodificar "${file.name}". ` +
    `El formato puede no estar soportado por tu navegador ` +
    `o el archivo puede estar corrupto. ` +
    `Formatos recomendados: WAV, MP3, FLAC, OGG, M4A/AAC.`
  );
}

// ============================================================
// Decodificar con timeout (evita cuelgues en archivos problemáticos)
// ============================================================
function decodeWithTimeout(ctx, arrayBuffer, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error('Timeout al decodificar el audio'));
      }
    }, timeoutMs);

    ctx.decodeAudioData(
      arrayBuffer,
      (buffer) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(buffer);
        }
      },
      (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err || new Error('decodeAudioData rechazó el archivo'));
        }
      }
    );
  });
}

// ============================================================
// Detección de formatos soportados por el navegador
// Útil para avisar al usuario antes de intentar decodificar
// ============================================================
export function isFormatSupported(mimeType) {
  const audio = document.createElement('audio');
  return audio.canPlayType(mimeType) !== '';
}

export function getSupportedFormats() {
  const formats = {
    wav:   isFormatSupported('audio/wav'),
    mp3:   isFormatSupported('audio/mpeg'),
    flac:  isFormatSupported('audio/flac'),
    ogg:   isFormatSupported('audio/ogg'),
    aac:   isFormatSupported('audio/aac'),
    m4a:   isFormatSupported('audio/mp4'),
    webm:  isFormatSupported('audio/webm'),
  };
  return formats;
}

// ============================================================
// Helpers de MIME y extensión
// ============================================================
export function mimeFor(format) {
  return {
    wav: 'audio/wav',
    flac: 'audio/flac',
    mp3: 'audio/mpeg',
    aac: 'audio/mp4',
    ogg: 'audio/ogg',
  }[format] || 'application/octet-stream';
}

export function extFor(format) {
  return {
    wav: 'wav',
    flac: 'flac',
    mp3: 'mp3',
    aac: 'm4a',
    ogg: 'ogg',
  }[format] || 'bin';
}
