// ============================================================
// Meow Wave App — Núcleo
// ============================================================
import * as FX from './effects.js';
import { exportBuffer, importAudioFile } from './codecs.js';

// ---------- Estado ----------
let audioCtx = null;
let audioBuffer = null;
let sourceNode = null;
let selection = { start: 0, end: 0 };
let isPlaying = false;
let isRecording = false;
let mediaRecorder = null;
let recordedChunks = [];
let rafId = null;

// Historial (deshacer/rehacer)
const history = [];
let historyIndex = -1;
const MAX_HISTORY = 25;

// ---------- DOM ----------
const canvas = document.getElementById('waveform');
const ctx = canvas.getContext('2d');
const timeDisplay = document.getElementById('timeDisplay');
const selectionInfo = document.getElementById('selectionInfo');
const btnRecord = document.getElementById('btnRecord');
const btnPlay = document.getElementById('btnPlay');
const btnStop = document.getElementById('btnStop');
const btnUndo = document.getElementById('btnUndo');
const btnRedo = document.getElementById('btnRedo');
const btnExport = document.getElementById('btnExport');
const btnReset = document.getElementById('btnReset');
const fileInput = document.getElementById('fileInput');
const effectsPanel = document.getElementById('effectsPanel');
const exportFormat = document.getElementById('exportFormat');
const exportSampleRate = document.getElementById('exportSampleRate');
const exportBitDepth = document.getElementById('exportBitDepth');

// ============================================================
// AudioContext
// ============================================================
function ensureAudioContext() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}

// ============================================================
// Historial
// ============================================================
function pushHistory(buffer) {
  if (historyIndex < history.length - 1) history.splice(historyIndex + 1);
  history.push(buffer);
  if (history.length > MAX_HISTORY) history.shift();
  historyIndex = history.length - 1;
  updateHistoryButtons();
}

function updateHistoryButtons() {
  btnUndo.disabled = historyIndex <= 0;
  btnRedo.disabled = historyIndex >= history.length - 1;
}

function undo() {
  if (historyIndex > 0) {
    historyIndex--;
    audioBuffer = history[historyIndex];
    selection = { start: 0, end: 0 };
    refreshAfterBufferChange();
  }
}

function redo() {
  if (historyIndex < history.length - 1) {
    historyIndex++;
    audioBuffer = history[historyIndex];
    selection = { start: 0, end: 0 };
    refreshAfterBufferChange();
  }
}

// ============================================================
// Carga de archivo
// ============================================================
fileInput.addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    audioBuffer = await importAudioFile(file);
    selection = { start: 0, end: 0 };
    pushHistory(audioBuffer);
    refreshAfterBufferChange();
  } catch (err) {
    alert('No se pudo decodificar el archivo: ' + err.message);
  }
});

function refreshAfterBufferChange() {
  drawWaveform();
  updateTimeDisplay();
  updateSelectionInfo();
  updateUIState();
  if (audioBuffer) {
    btnPlay.disabled = false;
    btnStop.disabled = false;
    btnExport.disabled = false;
    btnReset.disabled = false;
  }
}

// ============================================================
// Grabación
// ============================================================
btnRecord.addEventListener('click', async () => {
  if (isRecording) { stopRecording(); return; }
  try {
    ensureAudioContext();
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    mediaRecorder = new MediaRecorder(stream);
    recordedChunks = [];
    mediaRecorder.ondataavailable = (e) => { if (e.data.size > 0) recordedChunks.push(e.data); };
    mediaRecorder.onstop = async () => {
      stream.getTracks().forEach(t => t.stop());
      const blob = new Blob(recordedChunks, { type: 'audio/webm' });
      const arrayBuffer = await blob.arrayBuffer();
      try {
        audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
        selection = { start: 0, end: 0 };
        pushHistory(audioBuffer);
        refreshAfterBufferChange();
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
  if (mediaRecorder && mediaRecorder.state !== 'inactive') mediaRecorder.stop();
  isRecording = false;
  btnRecord.textContent = '● Grabar';
  btnRecord.classList.remove('recording');
}

// ============================================================
// Reproducción
// ============================================================
btnPlay.addEventListener('click', () => {
  if (!audioBuffer) return;
  if (isPlaying) { stopPlayback(); return; }

  ensureAudioContext();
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
  sourceNode.onended = () => { if (isPlaying) stopPlayback(); };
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

function animatePlayhead(startSec, durationSec) {
  const startTime = audioCtx.currentTime;
  function frame() {
    if (!isPlaying) return;
    const elapsed = audioCtx.currentTime - startTime;
    const currentSec = startSec + Math.min(elapsed, durationSec);
    drawWaveform(currentSec);
    updateTimeDisplay(currentSec);
    if (elapsed < durationSec) rafId = requestAnimationFrame(frame);
  }
  rafId = requestAnimationFrame(frame);
}

// ============================================================
// Dibujo de la forma de onda
// ============================================================
function drawWaveform(playheadSec = null) {
  const w = canvas.width, h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  if (!audioBuffer) {
    ctx.fillStyle = '#555';
    ctx.font = '16px system-ui';
    ctx.textAlign = 'center';
    ctx.fillText('🐱 Importa un archivo o graba audio para comenzar', w / 2, h / 2);
    return;
  }

  const data = audioBuffer.getChannelData(0);
  const step = Math.ceil(data.length / w);
  const amp = h / 2;

  if (selection.end > selection.start && audioBuffer.duration > 0) {
    const x1 = (selection.start / audioBuffer.duration) * w;
    const x2 = (selection.end / audioBuffer.duration) * w;
    ctx.fillStyle = 'rgba(108, 92, 231, 0.25)';
    ctx.fillRect(x1, 0, x2 - x1, h);
  }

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
    ctx.moveTo(i, amp + min * amp);
    ctx.lineTo(i, amp + max * amp);
  }
  ctx.stroke();

  ctx.strokeStyle = '#2a2a4a';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, amp);
  ctx.lineTo(w, amp);
  ctx.stroke();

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
// Selección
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

canvas.addEventListener('pointerup', () => { isDragging = false; updateUIState(); });

function xToTime(x) {
  const rect = canvas.getBoundingClientRect();
  const scaleX = canvas.width / rect.width;
  const canvasX = x * scaleX;
  return (canvasX / canvas.width) * audioBuffer.duration;
}

// ============================================================
// Aplicar efecto (con historial)
// ============================================================
async function applyEffect(fn, params = {}) {
  if (!audioBuffer) return;
  try {
    const newBuffer = await fn(audioBuffer, params);
    if (newBuffer) {
      audioBuffer = newBuffer;
      selection = { start: 0, end: 0 };
      pushHistory(audioBuffer);
      refreshAfterBufferChange();
    }
  } catch (err) {
    alert('Error al aplicar efecto: ' + err.message);
    console.error(err);
  }
}

// ============================================================
// Panel de efectos (pestañas)
// ============================================================
document.querySelectorAll('.tab').forEach(tab => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.effect-group').forEach(g => g.classList.remove('active'));
    tab.classList.add('active');
    document.getElementById('fx-' + tab.dataset.tab).classList.add('active');
  });
});

function buildEffectsPanel() {
  effectsPanel.innerHTML = `
    <!-- DOPPLER -->
    <div id="fx-doppler" class="effect-group active">
      <h4>Efecto Doppler</h4>
      <div class="effect-row">
        <label>Velocidad LFO: <input type="range" id="dopplerRate" min="0.1" max="3" step="0.1" value="1.5"></label>
        <label>Profundidad: <input type="range" id="dopplerDepth" min="0" max="0.8" step="0.05" value="0.3"></label>
        <button class="effect-btn" id="applyDoppler">Aplicar</button>
      </div>
    </div>

    <!-- DYNAMICS -->
    <div id="fx-dynamics" class="effect-group">
      <h4>Dynamics (Compresor)</h4>
      <div class="effect-row">
        <label>Umbral (dB): <input type="number" id="dynThreshold" value="-24" step="1"></label>
        <label>Ratio: <input type="number" id="dynRatio" value="4" step="0.5" min="1"></label>
        <button class="effect-btn" id="applyDynamics">Aplicar</button>
      </div>
    </div>

    <!-- ECHO -->
    <div id="fx-echo" class="effect-group">
      <h4>Echo</h4>
      <div class="effect-row">
        <label>Retardo (s): <input type="number" id="echoDelay" value="0.25" step="0.05" min="0.05"></label>
        <label>Feedback: <input type="number" id="echoFeedback" value="0.4" step="0.05" min="0" max="0.9"></label>
        <button class="effect-btn" id="applyEcho">Aplicar</button>
      </div>
    </div>

    <!-- COMPRESOR/EXPANSOR -->
    <div id="fx-compressor" class="effect-group">
      <h4>Compresor / Expansor</h4>
      <div class="effect-row">
        <label>Modo:
          <select id="compMode"><option value="compress">Compresor</option><option value="expand">Expansor</option></select>
        </label>
        <label>Umbral (dB): <input type="number" id="compThreshold" value="-20" step="1"></label>
        <label>Ratio: <input type="number" id="compRatio" value="4" step="0.5" min="1"></label>
        <button class="effect-btn" id="applyCompressor">Aplicar</button>
      </div>
    </div>

    <!-- FILTROS -->
    <div id="fx-filter" class="effect-group">
      <h4>Filtros</h4>
      <div class="effect-row">
        <button class="effect-btn" id="applyAutoOffset">Auto offset removal</button>
        <button class="effect-btn" id="applyPopClick">Pop / Click</button>
        <button class="effect-btn" id="applySmoother">Smoother</button>
      </div>
      <div class="effect-row">
        <label>Tipo:
          <select id="filterType">
            <option value="lowpass">Lowpass</option>
            <option value="highpass">Highpass</option>
            <option value="bandpass">Bandpass</option>
            <option value="notch">Bandstop</option>
          </select>
        </label>
        <label>Frecuencia (Hz): <input type="number" id="filterFreq" value="1000" step="10"></label>
        <label>Q: <input type="number" id="filterQ" value="1" step="0.1" min="0.1"></label>
        <button class="effect-btn" id="applyFilter">Aplicar</button>
      </div>
      <div class="effect-row">
        <label>EQ Low (dB): <input type="number" id="eqLow" value="0" step="1"></label>
        <label>EQ Mid (dB): <input type="number" id="eqMid" value="0" step="1"></label>
        <label>EQ High (dB): <input type="number" id="eqHigh" value="0" step="1"></label>
        <button class="effect-btn" id="applyEQ">Aplicar EQ</button>
      </div>
      <div class="effect-row">
        <button class="effect-btn" id="applyNoiseGate">Noise Gate</button>
        <button class="effect-btn" id="applyNoiseReduction">Noise Reduction</button>
        <button class="effect-btn" id="applySilenceReduction">Silence Reduction</button>
        <button class="effect-btn" id="applySpectrumFilter">Spectrum Filter</button>
      </div>
    </div>

    <!-- FLANGER -->
    <div id="fx-flanger" class="effect-group">
      <h4>Flanger</h4>
      <div class="effect-row">
        <label>Retardo (s): <input type="number" id="flangerDelay" value="0.003" step="0.001" min="0.001"></label>
        <label>Profundidad: <input type="number" id="flangerDepth" value="0.002" step="0.001" min="0"></label>
        <label>Feedback: <input type="number" id="flangerFeedback" value="0.5" step="0.05" min="0" max="0.9"></label>
        <button class="effect-btn" id="applyFlanger">Aplicar</button>
      </div>
    </div>

    <!-- ESTÉREO -->
    <div id="fx-stereo" class="effect-group">
      <h4>Estéreo</h4>
      <div class="effect-row">
        <button class="effect-btn" id="applyChannelMixer">Channel Mixer</button>
        <button class="effect-btn" id="applyMaxMatch">MaxMatch</button>
        <button class="effect-btn" id="applyReduceVocals">Reduce Vocals</button>
        <button class="effect-btn" id="applyStereoCenter">Stereo Center</button>
      </div>
      <div class="effect-row">
        <label>Pan: <input type="range" id="panAmount" min="-1" max="1" step="0.05" value="0"></label>
        <button class="effect-btn" id="applyPan">Aplicar Pan</button>
      </div>
    </div>

    <!-- VOLUMEN -->
    <div id="fx-volume" class="effect-group">
      <h4>Volumen</h4>
      <div class="effect-row">
        <button class="effect-btn" id="applyAutoGain">Auto Gain</button>
        <button class="effect-btn" id="applyMatchVolume">Match Volume</button>
        <button class="effect-btn" id="applyLoudness">Loudness</button>
        <button class="effect-btn" id="applyMaximize">Maximize Volume (Normalize)</button>
      </div>
      <div class="effect-row">
        <label>Cambio (dB): <input type="number" id="volumeDb" value="0" step="0.5"></label>
        <button class="effect-btn" id="applyChangeVolume">Change Volume</button>
      </div>
      <div class="effect-row">
        <label>Duración fade (s): <input type="number" id="fadeDuration" value="1" step="0.1" min="0.1"></label>
        <button class="effect-btn" id="applyFadeIn">Fade In</button>
        <button class="effect-btn" id="applyFadeOut">Fade Out</button>
        <button class="effect-btn" id="applyShapeVolume">Shape Volume</button>
      </div>
    </div>
  `;

  bindEffectButtons();
}

function bindEffectButtons() {
  // Doppler
  document.getElementById('applyDoppler')?.addEventListener('click', () =>
    applyEffect(FX.doppler, {
      rate: parseFloat(document.getElementById('dopplerRate').value),
      depth: parseFloat(document.getElementById('dopplerDepth').value),
    })
  );

  // Dynamics
  document.getElementById('applyDynamics')?.addEventListener('click', () =>
    applyEffect(FX.dynamics, {
      threshold: parseFloat(document.getElementById('dynThreshold').value),
      ratio: parseFloat(document.getElementById('dynRatio').value),
    })
  );

  // Echo
  document.getElementById('applyEcho')?.addEventListener('click', () =>
    applyEffect(FX.echo, {
      delayTime: parseFloat(document.getElementById('echoDelay').value),
      feedback: parseFloat(document.getElementById('echoFeedback').value),
    })
  );

  // Compresor/Expansor
  document.getElementById('applyCompressor')?.addEventListener('click', () =>
    applyEffect(FX.compressorExpander, {
      mode: document.getElementById('compMode').value,
      threshold: parseFloat(document.getElementById('compThreshold').value),
      ratio: parseFloat(document.getElementById('compRatio').value),
    })
  );

  // Filtros
  document.getElementById('applyAutoOffset')?.addEventListener('click', () => applyEffect(FX.autoOffsetRemoval));
  document.getElementById('applyPopClick')?.addEventListener('click', () => applyEffect(FX.popClickRemoval));
  document.getElementById('applySmoother')?.addEventListener('click', () => applyEffect(FX.smoother, { amount: 0.5 }));
  document.getElementById('applyFilter')?.addEventListener('click', () =>
    applyEffect(FX.biquadFilter, {
      type: document.getElementById('filterType').value,
      frequency: parseFloat(document.getElementById('filterFreq').value),
      Q: parseFloat(document.getElementById('filterQ').value),
    })
  );
  document.getElementById('applyEQ')?.addEventListener('click', () =>
    applyEffect(FX.parametricEQ, {
      lowGain: parseFloat(document.getElementById('eqLow').value),
      midGain: parseFloat(document.getElementById('eqMid').value),
      highGain: parseFloat(document.getElementById('eqHigh').value),
    })
  );
  document.getElementById('applyNoiseGate')?.addEventListener('click', () => applyEffect(FX.noiseGate));
  document.getElementById('applyNoiseReduction')?.addEventListener('click', () => applyEffect(FX.noiseReduction));
  document.getElementById('applySilenceReduction')?.addEventListener('click', () => applyEffect(FX.silenceReduction));
  document.getElementById('applySpectrumFilter')?.addEventListener('click', () => applyEffect(FX.spectrumFilter));

  // Flanger
  document.getElementById('applyFlanger')?.addEventListener('click', () =>
    applyEffect(FX.flanger, {
      delay: parseFloat(document.getElementById('flangerDelay').value),
      depth: parseFloat(document.getElementById('flangerDepth').value),
      feedback: parseFloat(document.getElementById('flangerFeedback').value),
    })
  );

  // Estéreo
  document.getElementById('applyChannelMixer')?.addEventListener('click', () => applyEffect(FX.channelMixer));
  document.getElementById('applyMaxMatch')?.addEventListener('click', () => applyEffect(FX.maxMatch));
  document.getElementById('applyReduceVocals')?.addEventListener('click', () => applyEffect(FX.reduceVocals));
  document.getElementById('applyStereoCenter')?.addEventListener('click', () => applyEffect(FX.stereoCenter));
  document.getElementById('applyPan')?.addEventListener('click', () =>
    applyEffect(FX.pan, { pan: parseFloat(document.getElementById('panAmount').value) })
  );

  // Volumen
  document.getElementById('applyAutoGain')?.addEventListener('click', () => applyEffect(FX.autoGain));
  document.getElementById('applyMatchVolume')?.addEventListener('click', () => applyEffect(FX.matchVolume));
  document.getElementById('applyLoudness')?.addEventListener('click', () => applyEffect(FX.loudness));
  document.getElementById('applyMaximize')?.addEventListener('click', () => applyEffect(FX.maximizeVolume));
  document.getElementById('applyChangeVolume')?.addEventListener('click', () =>
    applyEffect(FX.changeVolume, { gainDb: parseFloat(document.getElementById('volumeDb').value) })
  );
  document.getElementById('applyFadeIn')?.addEventListener('click', () =>
    applyEffect(FX.fadeIn, { duration: parseFloat(document.getElementById('fadeDuration').value) })
  );
  document.getElementById('applyFadeOut')?.addEventListener('click', () =>
    applyEffect(FX.fadeOut, { duration: parseFloat(document.getElementById('fadeDuration').value) })
  );
  document.getElementById('applyShapeVolume')?.addEventListener('click', () => applyEffect(FX.shapeVolume));
}

// ============================================================
// Exportación
// ============================================================
btnExport.addEventListener('click', async () => {
  if (!audioBuffer) return;
  const format = exportFormat.value;
  const sampleRate = parseInt(exportSampleRate.value);
  const bitDepth = exportBitDepth.value;

  // Para formatos lossy (MP3, AAC, OGG), bits no aplica
  const isLossy = ['mp3', 'aac', 'ogg'].includes(format);

  btnExport.disabled = true;
  btnExport.textContent = '⏳ Exportando...';

  try {
    const data = await exportBuffer(audioBuffer, {
      format,
      sampleRate,
      bitDepth: isLossy ? '16' : bitDepth,
      bitrate: 192,
    });

    const blob = new Blob([data], { type: mimeFor(format) });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `meow-wave-${Date.now()}.${extFor(format)}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  } catch (err) {
    alert('Error al exportar: ' + err.message);
    console.error(err);
  } finally {
    btnExport.disabled = false;
    btnExport.textContent = '⬇ Descargar';
  }
});

function mimeFor(format) {
  return { wav: 'audio/wav', flac: 'audio/flac', mp3: 'audio/mpeg', aac: 'audio/mp4', ogg: 'audio/ogg' }[format] || 'application/octet-stream';
}
function extFor(format) {
  return { wav: 'wav', flac: 'flac', mp3: 'mp3', aac: 'm4a', ogg: 'ogg' }[format] || 'bin';
}

// ============================================================
// Reiniciar
// ============================================================
btnReset.addEventListener('click', () => {
  if (!confirm('¿Reiniciar y perder los cambios actuales?')) return;
  audioBuffer = null;
  selection = { start: 0, end: 0 };
  history.length = 0;
  historyIndex = -1;
  drawWaveform();
  updateTimeDisplay();
  updateSelectionInfo();
  updateUIState();
  btnPlay.disabled = true;
  btnStop.disabled = true;
  btnExport.disabled = true;
  btnReset.disabled = true;
  btnUndo.disabled = true;
  btnRedo.disabled = true;
});

// ============================================================
// Utilidades
// ============================================================
function hasSelection() { return selection.end > selection.start && audioBuffer; }
function updateTimeDisplay(currentSec = null) {
  const dur = audioBuffer ? audioBuffer.duration : 0;
  const cur = currentSec !== null ? currentSec : 0;
  timeDisplay.textContent = `${formatTime(cur)} / ${formatTime(dur)}`;
}
function formatTime(sec) {
  const m = Math.floor(sec / 60), s = Math.floor(sec % 60), ms = Math.floor((sec % 1) * 100);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms).padStart(2, '0')}`;
}
function updateSelectionInfo() {
  if (hasSelection()) {
    selectionInfo.textContent = `Selección: ${formatTime(selection.start)} → ${formatTime(selection.end)} (${formatTime(selection.end - selection.start)})`;
  } else {
    selectionInfo.textContent = 'Selección: ninguna';
  }
}
function updateUIState() {
  const hasBuf = !!audioBuffer;
  btnUndo.disabled = historyIndex <= 0;
  btnRedo.disabled = historyIndex >= history.length - 1;
  if (!hasBuf) { btnExport.disabled = true; btnReset.disabled = true; }
}

// ============================================================
// Arranque
// ============================================================
buildEffectsPanel();
drawWaveform();
updateUIState();

// Botones undo/redo
btnUndo.addEventListener('click', undo);
btnRedo.addEventListener('click', redo);

// ============================================================
// ATAJOS DE TECLADO
// ============================================================
document.addEventListener('keydown', (e) => {
  // Ignorar si el foco está en un input/select/textarea
  const tag = e.target.tagName;
  if (['INPUT', 'SELECT', 'TEXTAREA'].includes(tag)) return;

  const ctrl = e.ctrlKey || e.metaKey;

  // Espacio: Reproducir / Pausar
  if (e.code === 'Space') {
    e.preventDefault();
    if (audioBuffer) btnPlay.click();
  }

  // Ctrl+Z: Deshacer
  if (ctrl && e.key.toLowerCase() === 'z' && !e.shiftKey) {
    e.preventDefault();
    undo();
  }

  // Ctrl+Y o Ctrl+Shift+Z: Rehacer
  if ((ctrl && e.key.toLowerCase() === 'y') || (ctrl && e.shiftKey && e.key.toLowerCase() === 'z')) {
    e.preventDefault();
    redo();
  }

  // Ctrl+S: Exportar
  if (ctrl && e.key.toLowerCase() === 's') {
    e.preventDefault();
    if (!btnExport.disabled) btnExport.click();
  }

  // Supr: Eliminar selección (cortar)
  if (e.key === 'Delete' && hasSelection()) {
    e.preventDefault();
    // Reutiliza la lógica de cortar
    const sr = audioBuffer.sampleRate;
    const startSample = Math.floor(selection.start * sr);
    const endSample = Math.floor(selection.end * sr);
    const newLength = audioBuffer.length - (endSample - startSample);
    const newBuffer = audioCtx.createBuffer(audioBuffer.numberOfChannels, newLength, sr);
    for (let ch = 0; ch < audioBuffer.numberOfChannels; ch++) {
      const oldData = audioBuffer.getChannelData(ch);
      const newData = newBuffer.getChannelData(ch);
      newData.set(oldData.subarray(0, startSample), 0);
      newData.set(oldData.subarray(endSample), startSample);
    }
    audioBuffer = newBuffer;
    selection = { start: 0, end: 0 };
    pushHistory(audioBuffer);
    refreshAfterBufferChange();
  }

  // Ctrl+O: Abrir archivo
  if (ctrl && e.key.toLowerCase() === 'o') {
    e.preventDefault();
    fileInput.click();
  }
});

// Service Worker
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(err => console.warn('SW:', err));
  });
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((err) => {
      console.warn('SW registration failed:', err);
    });
  });
}
