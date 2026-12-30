// multitrack.js — Motor multipista y persistencia

let audioCtx = null;
function getCtx() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}

// ============================================================
// MODELO DE PISTA
// ============================================================
export class Track {
  constructor({ id, name, buffer, volume = 1.0, pan = 0.0, muted = false, solo = false }) {
    this.id = id ?? crypto.randomUUID();
    this.name = name ?? `Pista ${Date.now()}`;
    this.buffer = buffer ?? null; // AudioBuffer
    this.volume = volume;
    this.pan = pan;
    this.muted = muted;
    this.solo = solo;
  }

  toJSON() {
    return {
      id: this.id, name: this.name,
      volume: this.volume, pan: this.pan,
      muted: this.muted, solo: this.solo,
    };
  }
}

// ============================================================
// MEZCLA (renderiza todas las pistas activas en un solo AudioBuffer)
// ============================================================
export async function mixTracks(tracks, { sampleRate = 44100 } = {}) {
  const active = tracks.filter(t => t.buffer && !t.muted && (tracks.every(x => !x.solo) || t.solo));
  if (active.length === 0) return null;

  // Duración total = máximo de las pistas
  const maxDuration = Math.max(...active.map(t => t.buffer.duration));
  const totalLength = Math.ceil(maxDuration * sampleRate);
  const numCh = Math.max(2, ...active.map(t => t.buffer.numberOfChannels));

  const offline = new OfflineAudioContext(numCh, totalLength, sampleRate);

  for (const track of active) {
    const src = offline.createBufferSource();
    src.buffer = track.buffer;

    const gain = offline.createGain();
    gain.gain.value = track.volume;

    const panner = offline.createStereoPanner();
    panner.pan.value = track.pan;

    src.connect(gain).connect(panner).connect(offline.destination);
    src.start(0);
  }

  return offline.startRendering();
}

// ============================================================
// PERSISTENCIA EN INDEXEDDB
// ============================================================
const DB_NAME = 'MeowWaveDB';
const DB_VERSION = 1;
const STORE_PROJECTS = 'projects';
const STORE_ASSETS = 'assets';

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_PROJECTS)) {
        db.createObjectStore(STORE_PROJECTS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_ASSETS)) {
        db.createObjectStore(STORE_ASSETS, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// Guardar proyecto: metadatos + cada buffer como Blob WAV
export async function saveProject(projectId, tracks) {
  const db = await openDB();
  const tx = db.transaction([STORE_PROJECTS, STORE_ASSETS], 'readwrite');
  const projects = tx.objectStore(STORE_PROJECTS);
  const assets = tx.objectStore(STORE_ASSETS);

  const trackMeta = [];
  for (const track of tracks) {
    trackMeta.push(track.toJSON());
    if (track.buffer) {
      const blob = audioBufferToWavBlob(track.buffer);
      assets.put({ id: `${projectId}:${track.id}`, blob });
    }
  }

  projects.put({
    id: projectId,
    updatedAt: Date.now(),
    tracks: trackMeta,
  });

  await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
}

// Cargar proyecto: reconstruye pistas con sus AudioBuffers
export async function loadProject(projectId) {
  const db = await openDB();
  const tx = db.transaction([STORE_PROJECTS, STORE_ASSETS], 'readonly');
  const projects = tx.objectStore(STORE_PROJECTS);
  const assets = tx.objectStore(STORE_ASSETS);

  const project = await requestToPromise(projects.get(projectId));
  if (!project) return null;

  const tracks = [];
  for (const meta of project.tracks) {
    const asset = await requestToPromise(assets.get(`${projectId}:${meta.id}`));
    let buffer = null;
    if (asset?.blob) {
      const arrayBuffer = await asset.blob.arrayBuffer();
      buffer = await getCtx().decodeAudioData(arrayBuffer);
    }
    tracks.push(new Track({ ...meta, buffer }));
  }
  return tracks;
}

function requestToPromise(req) {
  return new Promise((res, rej) => {
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}

// Convertir AudioBuffer a Blob WAV (PCM 16-bit) para IndexedDB
function audioBufferToWavBlob(buffer) {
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

  writeStr('RIFF'); writeU32(length - 8); writeStr('WAVE'); writeStr('fmt ');
  writeU32(16); writeU16(1); writeU16(numCh); writeU32(sr);
  writeU32(sr * numCh * 2); writeU16(numCh * 2); writeU16(16);
  writeStr('data'); writeU32(length - 44);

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
