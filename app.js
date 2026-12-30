// ============================================================
// Meow Wave App — Núcleo unificado
// Multipista + historial + atajos + medidor + referencia + PWA
// ============================================================

import * as FX from './effects.js';
import { exportBuffer, importAudioFile } from './codecs.js';
import { convolutionReverb, distortion, createOriginals } from './advanced.js';
import { Track, mixTracks, saveProject, loadProject } from './multitrack.js';
import {
  measurePeakDb, measureRmsDb, measureIntegratedLufs,
  normalizeToDb, normalizeToLufs, formatDb, formatLufs,
} from './meter.js';

// ---------- Estado global ----------
let audioCtx = null;
let audioBuffer = null;
let tracks = [];
let currentTrackId = null;
let sourceNode = null;
let analyserNode = null;
let selection = { start: 0, end: 0 };
let isPlaying = false;
let isRecording = false;
let mediaRecorder = null;
let recordedChunks = [];
let rafId = null;
let meterRafId = null;
let mixedCache = null;

// Referencia
let referenceBuffer = null;
let referenceMetrics = null; // { peakDb, rmsDb, lufs }

// ---------- DOM ----------
const $ = (id) => document.getElementById(id);

const canvas           = $('waveform');
const ctx              = canvas.getContext('2d');
const timeDisplay      = $('timeDisplay');
const selectionInfo    = $('selectionInfo');
const btnRecord        = $('btnRecord');
const btnPlay          = $('btnPlay');
const btnStop          = $('btnStop');
const btnUndo          = $('btnUndo');
const btnRedo          = $('btnRedo');
const btnExport        = $('btnExport');
const btnReset         = $('btnReset');
const fileInput        = $('fileInput');
const effectsPanel     = $('effectsPanel');
const exportFormat     = $('exportFormat');
const exportSampleRate = $('exportSampleRate');
const exportBitDepth   = $('exportBitDepth');

const btnAddTrack    = $('btnAddTrack');
const btnMixExport   = $('btnMixExport');
const btnSaveProject = $('btnSaveProject');
const btnLoadProject = $('btnLoadProject');
const tracksList     = $('tracksList');

// Medidor
const meterPeak     = $('meterPeak');
const meterRms      = $('meterRms');
const meterLufs     = $('meterLufs');
const meterPeakBar  = $('meterPeakBar');
const meterLufsBar  = $('meterLufsBar');

// Referencia
const referenceInput     = $('referenceInput');
const btnClearReference  = $('btnClearReference');
const referenceInfo      = $('referenceInfo');
const btnMatchRefPeak    = $('btnMatchRefPeak');
const btnMatchRefLufs    = $('btnMatchRefLufs');

// ============================================================
// AudioContext
// ============================================================
function ensureAudioContext() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}

// ============================================================
// Gestión de pistas
// ============================================================
function getActiveTrack() {
  return tracks.find(t => t.id === currentTrackId) || null;
}

function createNewTrack(name, buffer = null) {
  const track = new Track({ name, buffer, volume: 1.0, pan: 0.0, muted: false, solo: false });
  track._history = buffer ? [buffer] : [];
  track._historyIndex = buffer ? 0 : -1;
  tracks.push(track);
  return track;
}

function switchTrack(id) {
  const current = getActiveTrack();
  if (current && audioBuffer) current.buffer = audioBuffer;

  currentTrackId = id;
  const next = tracks.find(t => t.id === id);
  audioBuffer = next?.buffer || null;
  selection = { start: 0, end: 0 };

  drawWaveform();
  updateTimeDisplay();
  updateSelectionInfo();
  updateUIState();
  renderTracksList();
  updateStaticMeter();
}

function deleteTrack(id) {
  const idx = tracks.findIndex(t => t.id === id);
  if (idx === -1) return;
  if (tracks.length === 1) { alert('No se puede eliminar la última pista'); return; }
  tracks.splice(idx, 1);
  if (currentTrackId === id) {
    switchTrack(tracks[0].id);
  } else {
    renderTracksList();
  }
  invalidateMixCache();
}

function invalidateMixCache() { mixedCache = null; }

async function getMixedBuffer() {
  if (mixedCache) return mixedCache;
  if (tracks.length === 1 && tracks[0].buffer) return tracks[0].buffer;
  mixedCache = await mixTracks(tracks);
  return mixedCache;
}

// ============================================================
// Panel de pistas
// ============================================================
function renderTracksList() {
  if (!tracksList) return;
  tracksList.innerHTML = '';

  tracks.forEach(track => {
    const row = document.createElement('div');
    row.className = 'track-item' + (track.id === currentTrackId ? ' active' : '');
    row.innerHTML = `
      <span class="track-name" data-id="${track.id}">${track.name}</span>
      <label>Vol: <input type="range" min="0" max="1.5" step="0.05" value="${track.volume}" data-role="volume" data-id="${track.id}"></label>
      <label>Pan: <input type="range" min="-1" max="1" step="0.05" value="${track.pan}" data-role="pan" data-id="${track.id}"></label>
      <div class="track-actions">
        <button data-action="mute" data-id="${track.id}" title="Silenciar">${track.muted ? '🔇' : '🔊'}</button>
        <button data-action="solo" data-id="${track.id}" title="Solo" style="${track.solo ? 'border-color:#6c5ce7' : ''}">🎯</button>
        <button data-action="delete" data-id="${track.id}" title="Eliminar">🗑️</button>
      </div>
    `;
    tracksList.appendChild(row);
  });

  tracksList.querySelectorAll('.track-name').forEach(el => {
    el.addEventListener('click', () => switchTrack(el.dataset.id));
  });
  tracksList.querySelectorAll('input[data-role="volume"]').forEach(el => {
    el.addEventListener('input', () => {
      const track = tracks.find(t => t.id === el.dataset.id);
      if (track) track.volume = parseFloat(el.value);
      invalidateMixCache();
    });
  });
  tracksList.querySelectorAll('input[data-role="pan"]').forEach(el => {
    el.addEventListener('input', () => {
      const track = tracks.find(t => t.id === el.dataset.id);
      if (track) track.pan = parseFloat(el.value);
      invalidateMixCache();
    });
  });
  tracksList.querySelectorAll('button[data-action="mute"]').forEach(el => {
    el.addEventListener('click', () => {
      const track = tracks.find(t => t.id === el.dataset.id);
      if (track) { track.muted = !track.muted; renderTracksList(); invalidateMixCache(); }
    });
  });
  tracksList.querySelectorAll('button[data-action="solo"]').forEach(el => {
    el.addEventListener('click', () => {
      const track = tracks.find(t => t.id === el.dataset.id);
      if (track) { track.solo = !track.solo; renderTracksList(); invalidateMixCache(); }
    });
  });
  tracksList.querySelectorAll('button[data-action="delete"]').forEach(el => {
    el.addEventListener('click', () => deleteTrack(el.dataset.id));
  });
}

// ============================================================
// Historial por pista
// ============================================================
function pushHistory(buffer) {
  const track = getActiveTrack();
  if (!track) return;
  if (!track._history) track._history = [];
  if (typeof track._historyIndex !== 'number') track._historyIndex = -1;

  if (track._historyIndex < track._history.length - 1) {
    track._history.splice(track._historyIndex + 1);
  }
  track._history.push(buffer);
  if (track._history.length > 25) track._history.shift();
  track._historyIndex = track._history.length - 1;
  updateHistoryButtons();
}

function updateHistoryButtons() {
  const track = getActiveTrack();
  const idx = track?._historyIndex ?? -1;
  const len = track?._history?.length ?? 0;
  btnUndo.disabled = !track || idx <= 0;
  btnRedo.disabled = !track || idx >= len - 1;
}

function undo() {
  const track = getActiveTrack();
  if (!track || (track._historyIndex ?? -1) <= 0) return;
  track._historyIndex--;
  audioBuffer = track._history[track._historyIndex];
  track.buffer = audioBuffer;
  selection = { start: 0, end: 0 };
  refreshAfterBufferChange();
  invalidateMixCache();
  updateStaticMeter();
}

function redo() {
  const track = getActiveTrack();
  if (!track || (track._historyIndex ?? -1) >= (track._history?.length ?? 0) - 1) return;
  track._historyIndex++;
  audioBuffer = track._history[track._historyIndex];
  track.buffer = audioBuffer;
  selection = { start: 0, end: 0 };
  refreshAfterBufferChange();
  invalidateMixCache();
  updateStaticMeter();
}

// ============================================================
// Importación de archivo (FIX: usa audioCtx compartido)
// ============================================================
fileInput.addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) { console.warn('No file selected'); return; }

  try {
    const sharedCtx = ensureAudioContext();
    const buffer = await importAudioFile(file, sharedCtx);

    const trackName = file.name.replace(/\.[^.]+$/, '') || `Audio ${tracks.length + 1}`;
    const track = createNewTrack(trackName, buffer);

    if (tracks.length === 1) {
      currentTrackId = track.id;
      audioBuffer = buffer;
    } else {
      switchTrack(track.id);
    }

    pushHistory(audioBuffer);
    refreshAfterBufferChange();
    renderTracksList();
    invalidateMixCache();
    updateStaticMeter();
  } catch (err) {
    console.error('Import error:', err);
    alert(err.message || 'No se pudo importar el archivo.');
  }

  fileInput.value = '';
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

    mediaRecorder.ondataavailable = (e) => {
      if (e.data.size > 0) recordedChunks.push(e.data);
    };

    mediaRecorder.onstop = async () => {
      stream.getTracks().forEach(t => t.stop());
      const blob = new Blob(recordedChunks, { type: 'audio/webm' });
      const arrayBuffer = await blob.arrayBuffer();
      try {
        const buffer = await audioCtx.decodeAudioData(arrayBuffer);
        const trackName = `Grabación ${new Date().toLocaleTimeString()}`;
        const track = createNewTrack(trackName, buffer);
        if (tracks.length === 1) {
          currentTrackId = track.id;
          audioBuffer = buffer;
        } else {
          switchTrack(track.id);
        }
        pushHistory(audioBuffer);
        refreshAfterBufferChange();
        renderTracksList();
        invalidateMixCache();
        updateStaticMeter();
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
// Reproducción (con AnalyserNode para medidor tiempo real)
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

  const gain = audioCtx.createGain();
  const activeTrack = getActiveTrack();
  gain.gain.value = activeTrack?.volume ?? 1.0;

  // Analyser para el medidor en tiempo real
  if (!analyserNode) {
    analyserNode = audioCtx.createAnalyser();
    analyserNode.fftSize = 2048;
  }

  sourceNode.connect(gain);
  gain.connect(analyserNode);
  analyserNode.connect(audioCtx.destination);

  sourceNode.start(0, start, duration);

  isPlaying = true;
  btnPlay.textContent = '⏸ Pausar';
  sourceNode.onended = () => { if (isPlaying) stopPlayback(); };
  animatePlayhead(start, duration);
  startRealtimeMeter();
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
  if (meterRafId) cancelAnimationFrame(meterRafId);
  drawWaveform();
  updateTimeDisplay();
  updateStaticMeter(); // restaurar valores estáticos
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
// Medidor en tiempo real durante reproducción
// ============================================================
function startRealtimeMeter() {
  if (!analyserNode) return;
  const dataArray = new Float32Array(analyserNode.fftSize);

  function update() {
    if (!isPlaying || !analyserNode) return;
    analyserNode.getFloatTimeDomainData(dataArray);

    let peak = 0, sum = 0;
    for (let i = 0; i < dataArray.length; i++) {
      const v = dataArray[i];
      const a = Math.abs(v);
      if (a > peak) peak = a;
      sum += v * v;
    }
    const rms = Math.sqrt(sum / dataArray.length);

    const peakDb = peak > 0 ? 20 * Math.log10(peak) : -Infinity;
    const rmsDb = rms > 0 ? 20 * Math.log10(rms) : -Infinity;
    const lufsApprox = rms > 0 ? -0.691 + 10 * Math.log10(sum / dataArray.length) : -Infinity;

    meterPeak.textContent = formatDb(peakDb);
    meterRms.textContent = formatDb(rmsDb);
    meterLufs.textContent = formatLufs(lufsApprox);

    updateMeterBars(peakDb, lufsApprox);
    updateMeterColor(peakDb);

    meterRafId = requestAnimationFrame(update);
  }
  meterRafId = requestAnimationFrame(update);
}

// ============================================================
// Medidor estático (tras edición / carga)
// ============================================================
let staticMeterTimeout = null;

async function updateStaticMeter() {
  if (staticMeterTimeout) clearTimeout(staticMeterTimeout);
  staticMeterTimeout = setTimeout(async () => {
    if (!audioBuffer) {
      meterPeak.textContent = '-∞ dB';
      meterRms.textContent = '-∞ dB';
      meterLufs.textContent = '-∞ LUFS';
      updateMeterBars(-Infinity, -Infinity);
      return;
    }
    try {
      const peakDb = measurePeakDb(audioBuffer);
      const rmsDb = measureRmsDb(audioBuffer);
      const lufs = await measureIntegratedLufs(audioBuffer);

      meterPeak.textContent = formatDb(peakDb);
      meterRms.textContent = formatDb(rmsDb);
      meterLufs.textContent = formatLufs(lufs);

      updateMeterBars(peakDb, lufs);
      updateMeterColor(peakDb);
    } catch (err) {
      console.warn('Error midiendo audio:', err);
    }
  }, 200);
}

function updateMeterBars(peakDb, lufs) {
  // Escala: -40 dB a 0 dB
  const peakPct = isFinite(peakDb) ? Math.max(0, Math.min(100, ((peakDb + 40) / 40) * 100)) : 0;
  // Escala LUFS: -40 a 0 LUFS
  const lufsPct = isFinite(lufs) ? Math.max(0, Math.min(100, ((lufs + 40) / 40) * 100)) : 0;

  if (meterPeakBar) meterPeakBar.style.width = peakPct + '%';
  if (meterLufsBar) meterLufsBar.style.width = lufsPct + '%';
}

function updateMeterColor(peakDb) {
  meterPeak.classList.remove('clipping', 'ok');
  if (peakDb >= -0.1) meterPeak.classList.add('clipping');
  else if (peakDb >= -6) meterPeak.classList.add('ok');
}

// ============================================================
// Dibujo de la onda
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
// Aplicar efecto a la pista activa
// ============================================================
async function applyEffectToCurrent(fn, params = {}) {
  if (!audioBuffer) return;
  try {
    const newBuffer = await fn(audioBuffer, params);
    if (newBuffer) {
      audioBuffer = newBuffer;
      const track = getActiveTrack();
      if (track) track.buffer = newBuffer;
      selection = { start: 0, end: 0 };
      pushHistory(audioBuffer);
      refreshAfterBufferChange();
      invalidateMixCache();
      updateStaticMeter();
    }
  } catch (err) {
    alert('Error al aplicar efecto: ' + err.message);
    console.error(err);
  }
}

// ============================================================
// Pestañas
// ============================================================
document.querySelectorAll('.tab').forEach(tab => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.effect-group').forEach(g => g.classList.remove('active'));
    tab.classList.add('active');
    const group = $('fx-' + tab.dataset.tab);
    if (group) group.classList.add('active');
  });
});

// ============================================================
// Panel de efectos (template)
// ============================================================
function buildEffectsPanel() {
  effectsPanel.innerHTML = `
    <div id="fx-doppler" class="effect-group active">
      <h4>Efecto Doppler</h4>
      <div class="effect-row">
        <label>Velocidad LFO: <input type="range" id="dopplerRate" min="0.1" max="3" step="0.1" value="1.5"></label>
        <label>Profundidad: <input type="range" id="dopplerDepth" min="0" max="0.8" step="0.05" value="0.3"></label>
        <button class="effect-btn" id="applyDoppler">Aplicar</button>
      </div>
    </div>

    <div id="fx-dynamics" class="effect-group">
      <h4>Dynamics (Compresor)</h4>
      <div class="effect-row">
        <label>Umbral (dB): <input type="number" id="dynThreshold" value="-24" step="1"></label>
        <label>Ratio: <input type="number" id="dynRatio" value="4" step="0.5" min="1"></label>
        <button class="effect-btn" id="applyDynamics">Aplicar</button>
      </div>
    </div>

    <div id="fx-echo" class="effect-group">
      <h4>Echo</h4>
      <div class="effect-row">
        <label>Retardo (s): <input type="number" id="echoDelay" value="0.25" step="0.05" min="0.05"></label>
        <label>Feedback: <input type="number" id="echoFeedback" value="0.4" step="0.05" min="0" max="0.9"></label>
        <button class="effect-btn" id="applyEcho">Aplicar</button>
      </div>
    </div>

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

    <div id="fx-flanger" class="effect-group">
      <h4>Flanger</h4>
      <div class="effect-row">
        <label>Retardo (s): <input type="number" id="flangerDelay" value="0.003" step="0.001" min="0.001"></label>
        <label>Profundidad: <input type="number" id="flangerDepth" value="0.002" step="0.001" min="0"></label>
        <label>Feedback: <input type="number" id="flangerFeedback" value="0.5" step="0.05" min="0" max="0.9"></label>
        <button class="effect-btn" id="applyFlanger">Aplicar</button>
      </div>
    </div>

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
      <!-- ✅ NUEVO: Normalización dB y LUFS -->
      <div class="normalize-section">
        <h5>Normalización</h5>
        <div class="effect-row">
          <label>Pico objetivo (dBFS): <input type="number" id="normPeakDb" value="-1" step="0.5" min="-40" max="0"></label>
          <button class="effect-btn" id="applyNormDb">Normalizar pico a dB</button>
        </div>
        <div class="effect-row">
          <label>LUFS objetivo: <input type="number" id="normLufs" value="-14" step="0.5" min="-40" max="0"></label>
          <button class="effect-btn" id="applyNormLufs">Normalizar a LUFS</button>
        </div>
      </div>
    </div>

    <div id="fx-reverb" class="effect-group">
      <h4>Reverb por convolución</h4>
      <div class="effect-row">
        <label>Sala:
          <select id="reverbRoom">
            <option value="room">Room</option>
            <option value="plate">Plate</option>
            <option value="hall" selected>Hall</option>
            <option value="cathedral">Cathedral</option>
          </select>
        </label>
        <label>Decaimiento: <input type="number" id="reverbDecay" value="3" step="0.1" min="0.5"></label>
        <label>Mezcla: <input type="range" id="reverbMix" min="0" max="1" step="0.05" value="0.35"></label>
        <button class="effect-btn" id="applyReverb">Aplicar</button>
      </div>
    </div>

    <div id="fx-distortion" class="effect-group">
      <h4>Distorsión (waveshaping)</h4>
      <div class="effect-row">
        <label>Tipo:
          <select id="distType">
            <option value="softClip">Soft Clip</option>
            <option value="hardClip">Hard Clip</option>
            <option value="smoothOverdrive">Smooth Overdrive</option>
            <option value="garageFuzz">Garage Fuzz</option>
            <option value="straightFuzz">Straight Fuzz</option>
            <option value="waveFolder">Wave Folder</option>
            <option value="bitCrusher">Bitcrusher</option>
          </select>
        </label>
        <label>Drive: <input type="range" id="distDrive" min="1" max="20" step="0.5" value="5"></label>
        <label>Mezcla: <input type="range" id="distMix" min="0" max="1" step="0.05" value="1"></label>
        <button class="effect-btn" id="applyDistortion">Aplicar</button>
      </div>
    </div>

    <div id="fx-originals" class="effect-group">
      <h4>Creación de originales (Adobe Audition)</h4>
      <p style="font-size:0.8rem;color:#888;margin-bottom:0.75rem;">
        Optimiza el audio para un medio destino con una cadena de efectos predefinida.
      </p>
      <div class="effect-row">
        <label>Medio destino:
          <select id="originalsMedium">
            <option value="radio">Radio</option>
            <option value="video">Vídeo</option>
            <option value="cd">CD</option>
            <option value="web">Web</option>
          </select>
        </label>
        <button class="effect-btn" id="applyOriginals">Aplicar</button>
      </div>
    </div>
  `;

  bindEffectButtons();
}

function bindEffectButtons() {
  $('applyDoppler')?.addEventListener('click', () =>
    applyEffectToCurrent(FX.doppler, {
      rate: parseFloat($('dopplerRate').value),
      depth: parseFloat($('dopplerDepth').value),
    })
  );

  $('applyDynamics')?.addEventListener('click', () =>
    applyEffectToCurrent(FX.dynamics, {
      threshold: parseFloat($('dynThreshold').value),
      ratio: parseFloat($('dynRatio').value),
    })
  );

  $('applyEcho')?.addEventListener('click', () =>
    applyEffectToCurrent(FX.echo, {
      delayTime: parseFloat($('echoDelay').value),
      feedback: parseFloat($('echoFeedback').value),
    })
  );

  $('applyCompressor')?.addEventListener('click', () =>
    applyEffectToCurrent(FX.compressorExpander, {
      mode: $('compMode').value,
      threshold: parseFloat($('compThreshold').value),
      ratio: parseFloat($('compRatio').value),
    })
  );

  $('applyAutoOffset')?.addEventListener('click', () => applyEffectToCurrent(FX.autoOffsetRemoval));
  $('applyPopClick')?.addEventListener('click', () => applyEffectToCurrent(FX.popClickRemoval));
  $('applySmoother')?.addEventListener('click', () => applyEffectToCurrent(FX.smoother, { amount: 0.5 }));
  $('applyFilter')?.addEventListener('click', () =>
    applyEffectToCurrent(FX.biquadFilter, {
      type: $('filterType').value,
      frequency: parseFloat($('filterFreq').value),
      Q: parseFloat($('filterQ').value),
    })
  );
  $('applyEQ')?.addEventListener('click', () =>
    applyEffectToCurrent(FX.parametricEQ, {
      lowGain: parseFloat($('eqLow').value),
      midGain: parseFloat($('eqMid').value),
      highGain: parseFloat($('eqHigh').value),
    })
  );
  $('applyNoiseGate')?.addEventListener('click', () => applyEffectToCurrent(FX.noiseGate));
  $('applyNoiseReduction')?.addEventListener('click', () => applyEffectToCurrent(FX.noiseReduction));
  $('applySilenceReduction')?.addEventListener('click', () => applyEffectToCurrent(FX.silenceReduction));
  $('applySpectrumFilter')?.addEventListener('click', () => applyEffectToCurrent(FX.spectrumFilter));

  $('applyFlanger')?.addEventListener('click', () =>
    applyEffectToCurrent(FX.flanger, {
      delay: parseFloat($('flangerDelay').value),
      depth: parseFloat($('flangerDepth').value),
      feedback: parseFloat($('flangerFeedback').value),
    })
  );

  $('applyChannelMixer')?.addEventListener('click', () => applyEffectToCurrent(FX.channelMixer));
  $('applyMaxMatch')?.addEventListener('click', () => applyEffectToCurrent(FX.maxMatch));
  $('applyReduceVocals')?.addEventListener('click', () => applyEffectToCurrent(FX.reduceVocals));
  $('applyStereoCenter')?.addEventListener('click', () => applyEffectToCurrent(FX.stereoCenter));
  $('applyPan')?.addEventListener('click', () =>
    applyEffectToCurrent(FX.pan, { pan: parseFloat($('panAmount').value) })
  );

  $('applyAutoGain')?.addEventListener('click', () => applyEffectToCurrent(FX.autoGain));
  $('applyMatchVolume')?.addEventListener('click', () => applyEffectToCurrent(FX.matchVolume));
  $('applyLoudness')?.addEventListener('click', () => applyEffectToCurrent(FX.loudness));
  $('applyMaximize')?.addEventListener('click', () => applyEffectToCurrent(FX.maximizeVolume));
  $('applyChangeVolume')?.addEventListener('click', () =>
    applyEffectToCurrent(FX.changeVolume, { gainDb: parseFloat($('volumeDb').value) })
  );
  $('applyFadeIn')?.addEventListener('click', () =>
    applyEffectToCurrent(FX.fadeIn, { duration: parseFloat($('fadeDuration').value) })
  );
  $('applyFadeOut')?.addEventListener('click', () =>
    applyEffectToCurrent(FX.fadeOut, { duration: parseFloat($('fadeDuration').value) })
  );
  $('applyShapeVolume')?.addEventListener('click', () => applyEffectToCurrent(FX.shapeVolume));

  // ✅ Normalización dB y LUFS
  $('applyNormDb')?.addEventListener('click', () =>
    applyEffectToCurrent(normalizeToDb, { targetDb: parseFloat($('normPeakDb').value) })
  );
  $('applyNormLufs')?.addEventListener('click', () =>
    applyEffectToCurrent(normalizeToLufs, { targetLufs: parseFloat($('normLufs').value) })
  );

  $('applyReverb')?.addEventListener('click', () =>
    applyEffectToCurrent(convolutionReverb, {
      room: $('reverbRoom').value,
      decay: parseFloat($('reverbDecay').value),
      mix: parseFloat($('reverbMix').value),
    })
  );

  $('applyDistortion')?.addEventListener('click', () =>
    applyEffectToCurrent(distortion, {
      type: $('distType').value,
      drive: parseFloat($('distDrive').value),
      mix: parseFloat($('distMix').value),
    })
  );

  $('applyOriginals')?.addEventListener('click', () =>
    applyEffectToCurrent(createOriginals, {
      medium: $('originalsMedium').value,
    })
  );
}

// ============================================================
// Audio de referencia
// ============================================================
referenceInput.addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;

  try {
    const sharedCtx = ensureAudioContext();
    const buffer = await importAudioFile(file, sharedCtx);

    referenceBuffer = buffer;
    const peakDb = measurePeakDb(buffer);
    const rmsDb = measureRmsDb(buffer);
    const lufs = await measureIntegratedLufs(buffer);
    referenceMetrics = { peakDb, rmsDb, lufs };

    referenceInfo.innerHTML =
      `<b>${file.name}</b>\n` +
      `Duración: ${buffer.duration.toFixed(2)} s · ` +
      `Canales: ${buffer.numberOfChannels} · ` +
      `SR: ${buffer.sampleRate} Hz\n` +
      `Pico: <b>${formatDb(peakDb)}</b> · ` +
      `RMS: <b>${formatDb(rmsDb)}</b> · ` +
      `LUFS: <b>${formatLufs(lufs)}</b>`;

    btnClearReference.disabled = false;
    btnMatchRefPeak.disabled = false;
    btnMatchRefLufs.disabled = false;
  } catch (err) {
    alert('No se pudo cargar la referencia: ' + err.message);
    console.error(err);
  }

  referenceInput.value = '';
});

btnClearReference.addEventListener('click', () => {
  referenceBuffer = null;
  referenceMetrics = null;
  referenceInfo.textContent = 'Sin referencia cargada';
  btnClearReference.disabled = true;
  btnMatchRefPeak.disabled = true;
  btnMatchRefLufs.disabled = true;
});

btnMatchRefPeak.addEventListener('click', async () => {
  if (!referenceMetrics || !audioBuffer) {
    alert('Carga una referencia y un audio primero');
    return;
  }
  await applyEffectToCurrent(normalizeToDb, { targetDb: referenceMetrics.peakDb });
});

btnMatchRefLufs.addEventListener('click', async () => {
  if (!referenceMetrics || !audioBuffer) {
    alert('Carga una referencia y un audio primero');
    return;
  }
  await applyEffectToCurrent(normalizeToLufs, { targetLufs: referenceMetrics.lufs });
});

// ============================================================
// Exportar pista activa
// ============================================================
btnExport.addEventListener('click', async () => {
  if (!audioBuffer) return;
  const format = exportFormat.value;
  const sampleRate = parseInt(exportSampleRate.value);
  const bitDepth = exportBitDepth.value;
  const isLossy = ['mp3', 'aac', 'ogg'].includes(format);

  btnExport.disabled = true;
  btnExport.textContent = '⏳ Exportando...';

  try {
    const data = await exportBuffer(audioBuffer, {
      format, sampleRate,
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

// ============================================================
// Exportar mezcla
// ============================================================
btnMixExport?.addEventListener('click', async () => {
  if (tracks.length === 0) { alert('No hay pistas'); return; }
  btnMixExport.disabled = true;
  btnMixExport.textContent = '⏳ Mezclando...';
  try {
    const mixed = await getMixedBuffer();
    if (!mixed) { alert('No hay audio para mezclar'); return; }
    const format = exportFormat.value;
    const sampleRate = parseInt(exportSampleRate.value);
    const bitDepth = exportBitDepth.value;
    const isLossy = ['mp3', 'aac', 'ogg'].includes(format);
    const data = await exportBuffer(mixed, {
      format, sampleRate,
      bitDepth: isLossy ? '16' : bitDepth,
      bitrate: 192,
    });
    const blob = new Blob([data], { type: mimeFor(format) });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `meow-wave-mix-${Date.now()}.${extFor(format)}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  } catch (err) {
    alert('Error al exportar mezcla: ' + err.message);
    console.error(err);
  } finally {
    btnMixExport.disabled = false;
    btnMixExport.textContent = '⬇ Exportar mezcla';
  }
});

function mimeFor(format) {
  return { wav: 'audio/wav', flac: 'audio/flac', mp3: 'audio/mpeg', aac: 'audio/mp4', ogg: 'audio/ogg' }[format] || 'application/octet-stream';
}
function extFor(format) {
  return { wav: 'wav', flac: 'flac', mp3: 'mp3', aac: 'm4a', ogg: 'ogg' }[format] || 'bin';
}

// ============================================================
// Guardar / Cargar proyecto
// ============================================================
const PROJECT_ID = 'current-project';

btnSaveProject?.addEventListener('click', async () => {
  if (tracks.length === 0) { alert('No hay nada que guardar'); return; }
  const current = getActiveTrack();
  if (current && audioBuffer) current.buffer = audioBuffer;
  btnSaveProject.disabled = true;
  btnSaveProject.textContent = '⏳ Guardando...';
  try {
    await saveProject(PROJECT_ID, tracks);
    btnSaveProject.textContent = '✅ Guardado';
    setTimeout(() => btnSaveProject.textContent = '💾 Guardar proyecto', 1500);
  } catch (err) {
    alert('Error al guardar: ' + err.message);
    btnSaveProject.textContent = '💾 Guardar proyecto';
    console.error(err);
  } finally {
    btnSaveProject.disabled = false;
  }
});

btnLoadProject?.addEventListener('click', async () => {
  btnLoadProject.disabled = true;
  btnLoadProject.textContent = '⏳ Cargando...';
  try {
    const loadedTracks = await loadProject(PROJECT_ID);
    if (!loadedTracks || loadedTracks.length === 0) {
      alert('No hay proyecto guardado');
      return;
    }
    tracks = loadedTracks;
    tracks.forEach(t => {
      t._history = t.buffer ? [t.buffer] : [];
      t._historyIndex = t.buffer ? 0 : -1;
    });
    currentTrackId = tracks[0].id;
    audioBuffer = tracks[0].buffer;
    selection = { start: 0, end: 0 };
    invalidateMixCache();
    refreshAfterBufferChange();
    renderTracksList();
    btnPlay.disabled = false;
    btnStop.disabled = false;
    btnExport.disabled = false;
    btnReset.disabled = false;
    updateStaticMeter();
  } catch (err) {
    alert('Error al cargar: ' + err.message);
    console.error(err);
  } finally {
    btnLoadProject.disabled = false;
    btnLoadProject.textContent = '📂 Cargar proyecto';
  }
});

// ============================================================
// Añadir pista vacía
// ============================================================
btnAddTrack?.addEventListener('click', () => {
  const track = createNewTrack(`Pista ${tracks.length + 1}`, null);
  if (tracks.length === 1) {
    currentTrackId = track.id;
    audioBuffer = null;
  }
  renderTracksList();
  updateUIState();
});

// ============================================================
// Reiniciar
// ============================================================
btnReset.addEventListener('click', () => {
  if (!confirm('¿Reiniciar y perder los cambios actuales?')) return;
  audioBuffer = null;
  tracks = [];
  currentTrackId = null;
  selection = { start: 0, end: 0 };
  invalidateMixCache();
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
  renderTracksList();
  updateStaticMeter();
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
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const ms = Math.floor((sec % 1) * 100);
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
  updateHistoryButtons();
  if (!hasBuf) {
    btnExport.disabled = true;
    btnReset.disabled = true;
  }
}

// ============================================================
// Cortar selección
// ============================================================
async function cutSelection() {
  if (!hasSelection()) return;
  ensureAudioContext();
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
  const track = getActiveTrack();
  if (track) track.buffer = newBuffer;
  selection = { start: 0, end: 0 };
  pushHistory(audioBuffer);
  refreshAfterBufferChange();
  invalidateMixCache();
  updateStaticMeter();
}

// ============================================================
// Atajos de teclado
// ============================================================
document.addEventListener('keydown', (e) => {
  const tag = e.target.tagName;
  if (['INPUT', 'SELECT', 'TEXTAREA'].includes(tag)) return;

  const ctrl = e.ctrlKey || e.metaKey;

  if (e.code === 'Space') { e.preventDefault(); if (audioBuffer) btnPlay.click(); }
  if (ctrl && e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
  if ((ctrl && e.key.toLowerCase() === 'y') || (ctrl && e.shiftKey && e.key.toLowerCase() === 'z')) { e.preventDefault(); redo(); }
  if (ctrl && e.key.toLowerCase() === 's') { e.preventDefault(); if (!btnExport.disabled) btnExport.click(); }
  if (ctrl && e.key.toLowerCase() === 'o') { e.preventDefault(); fileInput.click(); }
  if (e.key === 'Delete' && hasSelection()) { e.preventDefault(); cutSelection(); }
});

btnUndo.addEventListener('click', undo);
btnRedo.addEventListener('click', redo);

// ============================================================
// Arranque
// ============================================================
buildEffectsPanel();
drawWaveform();
updateUIState();
renderTracksList();
updateStaticMeter();

// ============================================================
// Service Worker
// ============================================================
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((err) => {
      console.warn('SW registration failed:', err);
    });
  });
}
