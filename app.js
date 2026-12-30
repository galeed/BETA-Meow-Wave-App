// ============================================================
// Estado global
// ============================================================
let audioCtx = null;
let audioBuffer = null;          // AudioBuffer actual (editado)
let sourceNode = null;           // Nodo de reproducción actual
let selection = { start: 0, end: 0 }; // en segundos
let isPlaying = false;
let isRecording = false;
let mediaRecorder = null;
let recordedChunks = [];
let rafId = null;

// Referencias DOM
const canvas = document.getElementById('waveform');
const ctx = canvas.getContext('2d');
const timeDisplay = document.getElementById('timeDisplay');
const selectionInfo = document.getElementById('selectionInfo');

// Botones
const btnRecord = document.getElementById('btnRecord');
const btnPlay = document.getElementById('btnPlay');
const btnStop = document.getElementById('btnStop');
const btnCut = document.getElementById('btnCut');
const btnSilence = document.getElementById('btnSilence');
const btnCrop = document.getElementById('btnCrop');
const btnFadeIn = document.getElementById('btnFadeIn');
const btnFadeOut = document.getElementById('btnFadeOut');
const btnNormalize = document.getElementById('btnNormalize');
const btnEcho = document.getElementById('btnEcho');
const btnExportWav = document.getElementById('btnExportWav');
const btnReset = document.getElementById('btnReset');
const fileInput = document.getElementById('fileInput');

// ============================================================
// Inicialización del AudioContext (requiere gesto del usuario)
// ============================================================
function ensureAudioContext() {
  if (!audioCtx) {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume();
  }
  return audioCtx;
}

// ============================================================
// Carga de archivo de audio
// ============================================================
fileInput.addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    ensureAudioContext();
    const arrayBuffer = await file.arrayBuffer();
    audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
    selection = { start: 0, end: 0 };
    onAudioLoaded();
  } catch (err) {
    alert('No se pudo decodificar el archivo: ' + err.message);
  }
});

function onAudioLoaded() {
  drawWaveform();
  updateTimeDisplay();
  updateUIState();
  btnPlay.disabled = false;
  btnStop.disabled = false;
}

// ============================================================
// Grabación con MediaRecorder (compatible con todos los navegadores)
// ============================================================
btnRecord.addEventListener('click', async () => {
  if (isRecording) {
    stopRecording();
    return;
  }
  try {
    ensureAudioContext();
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    mediaRecorder = new MediaRecorder(stream);
    recordedChunks = [];

    mediaRecorder.ondataavailable = (e) => {
      if (e.data.size > 0) recordedChunks.push(e.data);
    };

    mediaRecorder.onstop = async () => {
      stream.getTracks().forEach(t => t.stop());
      const blob = new Blob(recordedChunks, { type: 'audio/webm' });
      const arrayBuffer = await blob.arrayBuffer();
      try {
        audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
        selection = { start: 0, end: 0 };
        onAudioLoaded();
      } catch (err) {
        alert('Error al procesar la grabación: ' + err.message);
      }
    };

    mediaRecorder.start();
    isRecording = true;
    btnRecord.textContent = '⏹ Detener grabación';
    btnRecord.classList.add('recording');
  } catch (err) {
    alert('No se pudo acceder al micrófono: ' + err.message);
  }
});

function stopRecording() {
  if (mediaRecorder && mediaRecorder.state !== 'inactive') {
    mediaRecorder.stop();
  }
  isRecording = false;
  btnRecord.textContent = '● Grabar';
  btnRecord.classList.remove('recording');
}

// ============================================================
// Reproducción
// ============================================================
btnPlay.addEventListener('click', () => {
  if (!audioBuffer) return;
  if (isPlaying) {
    stopPlayback();
    return;
  }

  ensureAudioContext();

  // Si hay selección, reproducir solo la selección
  const start = selection.end > selection.start ? selection.start : 0;
  const duration = selection.end > selection.start
    ? selection.end - selection.start
    : audioBuffer.duration;

  sourceNode = audioCtx.createBufferSource();
  sourceNode.buffer = audioBuffer;
  sourceNode.connect(audioCtx.destination);
  sourceNode.start(0, start, duration);

  isPlaying = true;
  btnPlay.textContent = '⏸ Pausar';
  sourceNode.onended = () => {
    if (isPlaying) stopPlayback();
  };

  animatePlayhead(start, duration);
});

function stopPlayback() {
  if (sourceNode) {
    try { sourceNode.stop(); } catch (_) {}
    sourceNode.disconnect();
    sourceNode = null;
  }
  isPlaying = false;
  btnPlay.textContent = '▶ Reproducir';
  if (rafId) cancelAnimationFrame(rafId);
  drawWaveform();
  updateTimeDisplay();
}

btnStop.addEventListener('click', stopPlayback);

// ============================================================
// Animación del cabezal de reproducción
// ============================================================
function animatePlayhead(startSec, durationSec) {
  const startTime = audioCtx.currentTime;

  function frame() {
    if (!isPlaying) return;
    const elapsed = audioCtx.currentTime - startTime;
    const currentSec = startSec + Math.min(elapsed, durationSec);
    drawWaveform(currentSec);
    updateTimeDisplay(currentSec);
    if (elapsed < durationSec) {
      rafId = requestAnimationFrame(frame);
    }
  }
  rafId = requestAnimationFrame(frame);
}

// ============================================================
// Dibujo de la forma de onda (Canvas)
// ============================================================
function drawWaveform(playheadSec = null) {
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  if (!audioBuffer) {
    ctx.fillStyle = '#555';
    ctx.font = '16px system-ui';
    ctx.textAlign = 'center';
    ctx.fillText('Carga un archivo o graba audio para comenzar', w / 2, h / 2);
    return;
  }

  const data = audioBuffer.getChannelData(0);
  const step = Math.ceil(data.length / w);
  const amp = h / 2;

  // Fondo de la selección
  if (selection.end > selection.start && audioBuffer.duration > 0) {
    const x1 = (selection.start / audioBuffer.duration) * w;
    const x2 = (selection.end / audioBuffer.duration) * w;
    ctx.fillStyle = 'rgba(108, 92, 231, 0.25)';
    ctx.fillRect(x1, 0, x2 - x1, h);
  }

  // Onda
  ctx.strokeStyle = '#6c5ce7';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (let i = 0; i < w; i++) {
    let min = 1, max = -1;
    for (let j = 0; j < step; j++) {
      const val = data[i * step + j] || 0;
      if (val < min) min = val;
      if (val > max) max = val;
    }
    const y1 = amp + min * amp;
    const y2 = amp + max * amp;
    ctx.moveTo(i, y1);
    ctx.lineTo(i, y2);
  }
  ctx.stroke();

  // Línea central
  ctx.strokeStyle = '#2a2a4a';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, amp);
  ctx.lineTo(w, amp);
  ctx.stroke();

  // Cabezal de reproducción
  if (playheadSec !== null && audioBuffer.duration > 0) {
    const x = (playheadSec / audioBuffer.duration) * w;
    ctx.strokeStyle = '#e74c3c';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }
}

// ============================================================
// Selección con ratón / táctil en el canvas
// ============================================================
let isDragging = false;
let dragStartX = 0;

canvas.addEventListener('pointerdown', (e) => {
  if (!audioBuffer) return;
  isDragging = true;
  dragStartX = e.offsetX;
  const t = xToTime(e.offsetX);
  selection = { start: t, end: t };
  drawWaveform();
  updateSelectionInfo();
});

canvas.addEventListener('pointermove', (e) => {
  if (!isDragging || !audioBuffer) return;
  const t1 = xToTime(dragStartX);
  const t2 = xToTime(e.offsetX);
  selection = { start: Math.min(t1, t2), end: Math.max(t1, t2) };
  drawWaveform();
  updateSelectionInfo();
});

canvas.addEventListener('pointerup', () => {
  isDragging = false;
  updateUIState();
});

function xToTime(x) {
  const rect = canvas.getBoundingClientRect();
  const scaleX = canvas.width / rect.width;
  const canvasX = x * scaleX;
  return (canvasX / canvas.width) * audioBuffer.duration;
}

// ============================================================
// Operaciones de edición
// ============================================================
btnCut.addEventListener('click', () => {
  if (!hasSelection()) return;
  const sr = audioBuffer.sampleRate;
  const startSample = Math.floor(selection.start * sr);
  const endSample = Math.floor(selection.end * sr);
  const newLength = audioBuffer.length - (endSample - startSample);
  const newBuffer = audioCtx.createBuffer(
    audioBuffer.numberOfChannels,
    newLength,
    sr
  );

  for (let ch = 0; ch < audioBuffer.numberOfChannels; ch++) {
    const oldData = audioBuffer.getChannelData(ch);
    const newData = newBuffer.getChannelData(ch);
    newData.set(oldData.subarray(0, startSample), 0);
    newData.set(oldData.subarray(endSample), startSample);
  }

  audioBuffer = newBuffer;
  selection = { start: 0, end: 0 };
  afterEdit();
});

btnSilence.addEventListener('click', () => {
  if (!hasSelection()) return;
  const sr = audioBuffer.sampleRate;
  const startSample = Math.floor(selection.start * sr);
  const endSample = Math.floor(selection.end * sr);
  for (let ch = 0; ch < audioBuffer.numberOfChannels; ch++) {
    const data = audioBuffer.getChannelData(ch);
    for (let i = startSample; i < endSample; i++) data[i] = 0;
  }
  afterEdit();
});

btnCrop.addEventListener('click', () => {
  if (!hasSelection()) return;
  const sr = audioBuffer.sampleRate;
  const startSample = Math.floor(selection.start * sr);
  const endSample = Math.floor(selection.end * sr);
  const newLength = endSample - startSample;
  if (newLength <= 0) return;
  const newBuffer = audioCtx.createBuffer(
    audioBuffer.numberOfChannels,
    newLength,
    sr
  );
  for (let ch = 0; ch < audioBuffer.numberOfChannels; ch++) {
    const oldData = audioBuffer.getChannelData(ch);
    const newData = newBuffer.getChannelData(ch);
    newData.set(oldData.subarray(startSample, endSample), 0);
  }
  audioBuffer = newBuffer;
  selection = { start: 0, end: 0 };
  afterEdit();
});

btnFadeIn.addEventListener('click', () => {
  const sr = audioBuffer.sampleRate;
  const { start, end } = getEffectiveRange();
  const startSample = Math.floor(start * sr);
  const endSample = Math.floor(end * sr);
  const len = endSample - startSample;
  if (len <= 0) return;
  for (let ch = 0; ch < audioBuffer.numberOfChannels; ch++) {
    const data = audioBuffer.getChannelData(ch);
    for (let i = 0; i < len; i++) {
      data[startSample + i] *= i / len;
    }
  }
  afterEdit();
});

btnFadeOut.addEventListener('click', () => {
  const sr = audioBuffer.sampleRate;
  const { start, end } = getEffectiveRange();
  const startSample = Math.floor(start * sr);
  const endSample = Math.floor(end * sr);
  const len = endSample - startSample;
  if (len <= 0) return;
  for (let ch = 0; ch < audioBuffer.numberOfChannels; ch++) {
    const data = audioBuffer.getChannelData(ch);
    for (let i = 0; i < len; i++) {
      data[startSample + i] *= 1 - i / len;
    }
  }
  afterEdit();
});

btnNormalize.addEventListener('click', () => {
  let peak = 0;
  for (let ch = 0; ch < audioBuffer.numberOfChannels; ch++) {
    const data = audioBuffer.getChannelData(ch);
    for (let i = 0; i < data.length; i++) {
      const abs = Math.abs(data[i]);
      if (abs > peak) peak = abs;
    }
  }
  if (peak === 0) return;
  const gain = 1 / peak;
  for (let ch = 0; ch < audioBuffer.numberOfChannels; ch++) {
    const data = audioBuffer.getChannelData(ch);
    for (let i = 0; i < data.length; i++) data[i] *= gain;
  }
  afterEdit();
});

btnEcho.addEventListener('click', () => {
  const sr = audioBuffer.sampleRate;
  const delaySamples = Math.floor(0.25 * sr); // 250 ms
  const decay = 0.4;
  for (let ch = 0; ch < audioBuffer.numberOfChannels; ch++) {
    const data = audioBuffer.getChannelData(ch);
    for (let i = data.length - 1; i >= delaySamples; i--) {
      data[i] += data[i - delaySamples] * decay;
    }
  }
  afterEdit();
});

btnReset.addEventListener('click', () => {
  if (!confirm('¿Reiniciar y perder los cambios actuales?')) return;
  audioBuffer = null;
  selection = { start: 0, end: 0 };
  drawWaveform();
  updateTimeDisplay();
  updateUIState();
  btnPlay.disabled = true;
  btnStop.disabled = true;
  btnExportWav.disabled = true;
});

// ============================================================
// Exportar a WAV
// ============================================================
btnExportWav.addEventListener('click', () => {
  if (!audioBuffer) return;
  const wavBlob = audioBufferToWav(audioBuffer);
  const url = URL.createObjectURL(wavBlob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `audio-editado-${Date.now()}.wav`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
});

// ============================================================
// Utilidades
// ============================================================
function hasSelection() {
  return selection.end > selection.start && audioBuffer;
}

function getEffectiveRange() {
  return hasSelection()
    ? selection
    : { start: 0, end: audioBuffer ? audioBuffer.duration : 0 };
}

function afterEdit() {
  drawWaveform();
  updateTimeDisplay();
  updateSelectionInfo();
  updateUIState();
}

function updateTimeDisplay(currentSec = null) {
  const dur = audioBuffer ? audioBuffer.duration : 0;
  const cur = currentSec !== null ? currentSec : 0;
  timeDisplay.textContent = `${formatTime(cur)} / ${formatTime(dur)}`;
}

function formatTime(sec) {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const ms = Math.floor((sec % 1) * 100);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms).padStart(2, '0')}`;
}

function updateSelectionInfo() {
  if (hasSelection()) {
    const dur = selection.end - selection.start;
    selectionInfo.textContent = `Selección: ${formatTime(selection.start)} → ${formatTime(selection.end)} (${formatTime(dur)})`;
  } else {
    selectionInfo.textContent = 'Selección: ninguna';
  }
}

function updateUIState() {
  const hasBuf = !!audioBuffer;
  const hasSel = hasSelection();
  btnCut.disabled = !hasSel;
  btnSilence.disabled = !hasSel;
  btnCrop.disabled = !hasSel;
  btnFadeIn.disabled = !hasBuf;
  btnFadeOut.disabled = !hasBuf;
  btnNormalize.disabled = !hasBuf;
  btnEcho.disabled = !hasBuf;
  btnExportWav.disabled = !hasBuf;
  btnReset.disabled = !hasBuf;
}

// ============================================================
// Codificador WAV (PCM 16-bit)
// ============================================================
function audioBufferToWav(buffer) {
  const numCh = buffer.numberOfChannels;
  const sr = buffer.sampleRate;
  const length = buffer.length * numCh * 2 + 44;
  const arr = new ArrayBuffer(length);
  const view = new DataView(arr);
  const channels = [];
  for (let i = 0; i < numCh; i++) channels.push(buffer.getChannelData(i));

  let pos = 0;
  const writeStr = (s) => { for (let i = 0; i < s.length; i++) view.setUint8(pos++, s.charCodeAt(i)); };
  const writeU32 = (v) => { view.setUint32(pos, v, true); pos += 4; };
  const writeU16 = (v) => { view.setUint16(pos, v, true); pos += 2; };

  writeStr('RIFF');
  writeU32(length - 8);
  writeStr('WAVE');
  writeStr('fmt ');
  writeU32(16);
  writeU16(1);
  writeU16(numCh);
  writeU32(sr);
  writeU32(sr * numCh * 2);
  writeU16(numCh * 2);
  writeU16(16);
  writeStr('data');
  writeU32(length - 44);

  let offset = 44;
  for (let i = 0; i < buffer.length; i++) {
    for (let ch = 0; ch < numCh; ch++) {
      let s = Math.max(-1, Math.min(1, channels[ch][i]));
      s = s < 0 ? s * 0x8000 : s * 0x7FFF;
      view.setInt16(offset, s, true);
      offset += 2;
    }
  }
  return new Blob([arr], { type: 'audio/wav' });
}

// ============================================================
// Arranque
// ============================================================
drawWaveform();
updateUIState();

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((err) => {
      console.warn('SW registration failed:', err);
    });
  });
}
