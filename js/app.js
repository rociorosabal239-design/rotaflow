// RotaFlow Main Application Orchestrator

import {
  loadState,
  saveState,
  clearAllState,
  exportBackupJson,
  parseBackupJson
} from './storage.js';
import {
  DAY_NAMES,
  DAY_SHORT,
  DISPLAY_DAYS,
  TRAFFIC_LEVELS,
  TRAFFIC_PRESETS,
  DEFAULT_ZONES,
  timeToMinutes,
  getTrafficMultiplierAt,
  calibrateMatrixFromLogs
} from './traffic.js';
import {
  extractAddressesFromImage,
  fileToThumbUrl,
  extractCep,
  cleanAddressString
} from './ocr.js';
import {
  geocodeAddress,
  reverseGeocode,
  buildCostMatrix,
  solveTspOrder,
  evaluateSequence,
  fetchRouteGeometries,
  predictRouteByHour,
  buildGoogleMapsUrls,
  buildWazeUrl,
  buildGoogleMapsStopUrl,
  formatRouteShareText
} from './routing.js';
import { RotaMap } from './map.js';

// --- STATE ---
let state = loadState(TRAFFIC_PRESETS.sp, DEFAULT_ZONES);
let activeBrushLevel = 3; // default brush: Pico crítico
let isPaintingHeatmap = false;
let pendingOcrCandidates = [];
let pendingOcrThumbs = [];
let lastMatrixCache = null; // { nodes, distKm, baseMin, startIdx, endIdx, orderIndices, source }
let deferredInstallPrompt = null;
let pendingZoneCoords = null;

const $ = (id) => document.getElementById(id);

const mapCtrl = new RotaMap('map', {
  onMapClick: async (pickMode, latlng) => {
    mapCtrl.setPickMode(null);
    $('map-pick-banner').classList.add('hidden');
    toast('Obteniendo dirección del punto...', 'info');
    const addr = await reverseGeocode(latlng.lat, latlng.lng);

    if (pickMode === 'start') {
      state.startPoint = { address: addr, lat: latlng.lat, lng: latlng.lng, label: 'A' };
      $('start-address-input').value = addr;
      persistAndRender(false);
      toast('Punto de partida fijado en mapa', 'success');
    } else if (pickMode === 'end') {
      state.endPoint = { address: addr, lat: latlng.lat, lng: latlng.lng, label: 'B' };
      $('end-address-input').value = addr;
      persistAndRender(false);
      toast('Punto final fijo actualizado', 'success');
    } else if (pickMode === 'zone') {
      pendingZoneCoords = { lat: latlng.lat, lng: latlng.lng };
      $('zone-address').value = addr;
      toast('Centro de zona fijado', 'success');
    }
  }
});

// --- INIT ---
function init() {
  applyTheme(state.settings.theme || 'light');
  mapCtrl.init(state.settings.theme || 'light');

  // Register PWA Service Worker
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    $('btn-install-pwa').classList.remove('hidden');
  });

  bindEvents();
  syncSettingsForm();
  syncScheduleInputs();
  renderAll(true);

  // Restore last route cost cache if user already has a routeResult
  if (state.orders.length >= 1 && state.startPoint) {
    rebuildMatrixCacheQuietly();
  }
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  state.settings.theme = theme;
  mapCtrl.setTheme(theme);
}

function toast(message, type = 'info') {
  const wrap = $('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  wrap.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.2s';
    setTimeout(() => el.remove(), 220);
  }, 3200);
}

function uid(prefix = 'id') {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function persistAndRender(autoFitMap = false) {
  saveState(state);
  renderAll(autoFitMap);
}

function switchTab(tabName) {
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    const active = btn.dataset.tab === tabName;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `panel-${tabName}`);
  });

  // Update mobile view state too
  const ws = document.querySelector('.workspace');
  if (ws && tabName) {
    ws.dataset.mobileView = tabName;
  }
  document.querySelectorAll('.mnav-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mobile === tabName);
  });

  if (tabName === 'traffic') {
    $('chart-day-select').value = String(state.schedule.day);
    renderDepartureChart();
    renderHeatmap();
  }
  if (tabName === 'map') {
    mapCtrl.invalidate();
  }
}

// --- EVENTS ---
function bindEvents() {
  // Desktop tabs
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // Mobile bottom nav
  document.querySelectorAll('.mnav-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.mobile;
      if (target === 'map') {
        document.querySelector('.workspace').dataset.mobileView = 'map';
        document.querySelectorAll('.mnav-btn').forEach((b) => b.classList.toggle('active', b === btn));
        mapCtrl.invalidate();
        setTimeout(() => mapCtrl.fitAll(), 180);
      } else {
        switchTab(target);
      }
    });
  });

  // Header controls
  $('btn-traffic-shortcut').addEventListener('click', () => switchTab('traffic'));
  $('btn-theme-toggle').addEventListener('click', () => {
    const next = state.settings.theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    saveState(state);
  });
  $('btn-install-pwa').addEventListener('click', async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    $('btn-install-pwa').classList.add('hidden');
  });

  // Image OCR upload / drop / paste
  const dropzone = $('image-dropzone');
  const fileInput = $('file-input');
  const cameraInput = $('camera-input');

  $('btn-choose-files').addEventListener('click', (e) => {
    e.stopPropagation();
    fileInput.click();
  });
  $('btn-take-photo').addEventListener('click', (e) => {
    e.stopPropagation();
    cameraInput.click();
  });
  dropzone.addEventListener('click', () => fileInput.click());
  dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInput.click();
    }
  });
  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('dragover');
  });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    const files = Array.from(e.dataTransfer.files || []).filter((f) => f.type.startsWith('image/'));
    if (files.length) handleImagesUpload(files);
  });

  fileInput.addEventListener('change', (e) => {
    const files = Array.from(e.target.files || []);
    if (files.length) handleImagesUpload(files);
    e.target.value = '';
  });
  cameraInput.addEventListener('change', (e) => {
    const files = Array.from(e.target.files || []);
    if (files.length) handleImagesUpload(files);
    e.target.value = '';
  });

  // Paste screenshot directly with Ctrl+V
  document.addEventListener('paste', (e) => {
    const items = Array.from(e.clipboardData?.items || []);
    const imgFiles = items
      .filter((it) => it.type.startsWith('image/'))
      .map((it) => it.getAsFile())
      .filter(Boolean);
    if (imgFiles.length) {
      e.preventDefault();
      switchTab('orders');
      handleImagesUpload(imgFiles);
    }
  });

  $('btn-discard-ocr').addEventListener('click', () => {
    pendingOcrCandidates = [];
    pendingOcrThumbs = [];
    $('ocr-review-box').classList.add('hidden');
  });

  $('btn-add-ocr-selected').addEventListener('click', addSelectedOcrCandidates);

  // Manual orders
  $('btn-add-manual').addEventListener('click', addManualAddresses);
  $('btn-load-demo').addEventListener('click', loadSaoPauloDemo);
  $('btn-geocode-missing').addEventListener('click', geocodeMissingOrders);
  $('btn-clear-orders').addEventListener('click', () => {
    if (!state.orders.length) return;
    if (!confirm('¿Eliminar todos los pedidos de la lista actual?')) return;
    state.orders = [];
    state.routeResult = null;
    lastMatrixCache = null;
    persistAndRender(false);
    toast('Lista de pedidos limpiada', 'info');
  });
  $('btn-go-optimize').addEventListener('click', () => switchTab('route'));

  // Start / End points
  $('btn-geocode-start').addEventListener('click', () => geocodeDepotInput('start'));
  $('btn-geocode-end').addEventListener('click', () => geocodeDepotInput('end'));
  $('start-address-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') geocodeDepotInput('start');
  });
  $('end-address-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') geocodeDepotInput('end');
  });

  $('btn-gps-start').addEventListener('click', useGpsForStart);
  $('btn-pick-start').addEventListener('click', () => startMapPick('start', 'Toca en el mapa para fijar el punto de partida'));
  $('btn-pick-end').addEventListener('click', () => startMapPick('end', 'Toca en el mapa para fijar el punto final'));
  $('btn-pick-zone').addEventListener('click', () => {
    if (window.innerWidth <= 900) {
      document.querySelector('.workspace').dataset.mobileView = 'map';
      mapCtrl.invalidate();
    }
    startMapPick('zone', 'Toca en el mapa el centro de la zona de tráfico');
  });
  $('btn-cancel-pick').addEventListener('click', () => {
    mapCtrl.setPickMode(null);
    $('map-pick-banner').classList.add('hidden');
  });

  $('start-depot-select').addEventListener('change', (e) => {
    const dep = state.depots.find((d) => d.id === e.target.value);
    if (!dep) return;
    state.startPoint = { ...dep, label: 'A' };
    $('start-address-input').value = dep.address;
    e.target.value = '';
    persistAndRender(true);
    toast(`Salida: ${dep.name}`, 'success');
  });

  $('end-depot-select').addEventListener('change', (e) => {
    const dep = state.depots.find((d) => d.id === e.target.value);
    if (!dep) return;
    state.endPoint = { ...dep, label: 'B' };
    $('end-address-input').value = dep.address;
    e.target.value = '';
    persistAndRender(true);
    toast(`Llegada: ${dep.name}`, 'success');
  });

  // Route modes
  document.querySelectorAll('.mode-card').forEach((card) => {
    card.addEventListener('click', () => {
      state.routeMode = card.dataset.mode;
      persistAndRender(false);
    });
  });

  // Schedule & traffic options
  $('route-day-select').addEventListener('change', (e) => {
    state.schedule.day = Number(e.target.value);
    $('chart-day-select').value = String(state.schedule.day);
    reEvaluateExistingRoute();
    persistAndRender(false);
  });
  $('route-time-input').addEventListener('change', (e) => {
    state.schedule.time = e.target.value || '08:00';
    reEvaluateExistingRoute();
    persistAndRender(false);
  });
  $('service-minutes-input').addEventListener('change', (e) => {
    state.settings.serviceMinutes = Math.max(0, Math.min(60, Number(e.target.value) || 0));
    reEvaluateExistingRoute();
    persistAndRender(false);
  });
  $('use-traffic-toggle').addEventListener('change', (e) => {
    state.settings.useTraffic = e.target.checked;
    reEvaluateExistingRoute();
    persistAndRender(false);
  });
  $('btn-set-now').addEventListener('click', () => {
    const now = new Date();
    state.schedule.day = now.getDay();
    state.schedule.time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    syncScheduleInputs();
    reEvaluateExistingRoute();
    persistAndRender(false);
  });

  // Optimize CTA
  $('btn-optimize-route').addEventListener('click', optimizeCurrentRoute);

  // Route export
  $('btn-copy-route').addEventListener('click', async () => {
    if (!state.routeResult) return;
    const text = formatRouteShareText(state.routeResult, state.schedule, state.routeMode);
    try {
      await navigator.clipboard.writeText(text);
      toast('Ruta copiada al portapapeles', 'success');
    } catch {
      toast('No se pudo copiar automáticamente', 'error');
    }
  });

  $('btn-share-route').addEventListener('click', async () => {
    if (!state.routeResult) return;
    const text = formatRouteShareText(state.routeResult, state.schedule, state.routeMode);
    if (navigator.share) {
      try {
        await navigator.share({ title: 'Ruta RotaFlow', text });
        return;
      } catch {
        // user canceled or unsupported
      }
    }
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
  });

  $('btn-save-route-log').addEventListener('click', saveRouteLog);

  // Traffic Tab
  $('chart-day-select').addEventListener('change', () => renderDepartureChart());

  $('traffic-preset-select').addEventListener('change', (e) => {
    const preset = TRAFFIC_PRESETS[e.target.value];
    if (!preset) return;
    state.trafficMatrix = structuredClone(preset);
    e.target.value = '';
    reEvaluateExistingRoute();
    persistAndRender(false);
    toast('Perfil de tráfico aplicado y guardado', 'success');
  });

  document.querySelectorAll('.brush-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeBrushLevel = Number(btn.dataset.level);
      document.querySelectorAll('.brush-btn').forEach((b) => b.classList.toggle('active', b === btn));
    });
  });

  window.addEventListener('mouseup', () => {
    if (isPaintingHeatmap) {
      isPaintingHeatmap = false;
      reEvaluateExistingRoute();
      saveState(state);
      renderHeaderAndContext();
      renderDepartureChart();
    }
  });

  // Zones CRUD
  $('btn-toggle-zone-form').addEventListener('click', () => {
    $('zone-form').classList.toggle('hidden');
  });

  $('zone-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('zone-name').value.trim();
    const addr = $('zone-address').value.trim();
    if (!name) return;

    let coords = pendingZoneCoords;
    if (!coords && addr) {
      toast('Ubicando zona pico...', 'info');
      const hit = await geocodeAddress(addr, state.settings.defaultCity);
      if (hit) coords = { lat: hit.lat, lng: hit.lng };
    }
    if (!coords) {
      toast('Indica una dirección válida o elige el centro en el mapa', 'error');
      return;
    }

    const days = Array.from($('zone-days-chips').querySelectorAll('input:checked')).map((c) => Number(c.value));
    state.zones.unshift({
      id: uid('zone'),
      name,
      address: addr || `${coords.lat.toFixed(4)}, ${coords.lng.toFixed(4)}`,
      lat: coords.lat,
      lng: coords.lng,
      radiusKm: Math.max(0.4, Number($('zone-radius').value) || 2),
      days: days.length ? days : [1, 2, 3, 4, 5],
      startHour: $('zone-start-hour').value || '17:00',
      endHour: $('zone-end-hour').value || '20:00',
      mult: Number($('zone-mult').value) || 1.5,
      active: true
    });

    pendingZoneCoords = null;
    e.target.reset();
    $('zone-form').classList.add('hidden');
    reEvaluateExistingRoute();
    persistAndRender(false);
    toast(`Zona "${name}" guardada en memoria`, 'success');
  });

  $('btn-calibrate-traffic').addEventListener('click', () => {
    if (!state.logs.length) {
      toast('Registra al menos una entrega o ruta real primero', 'info');
      return;
    }
    const { updatedMatrix, updatedSlots } = calibrateMatrixFromLogs(state.trafficMatrix, state.logs);
    state.trafficMatrix = updatedMatrix;
    reEvaluateExistingRoute();
    persistAndRender(false);
    toast(
      updatedSlots > 0
        ? `Memoria calibrada: ${updatedSlots} franja(s) ajustadas con tus datos reales`
        : 'Tu memoria semanal ya coincide con tus registros reales',
      'success'
    );
  });

  // Map quick controls
  $('btn-map-fit').addEventListener('click', () => mapCtrl.fitAll());
  $('btn-map-zones').addEventListener('click', () => {
    const next = !mapCtrl.showZones;
    mapCtrl.toggleZones(next);
    $('btn-map-zones').classList.toggle('active', next);
  });
  $('btn-map-gps').addEventListener('click', () => {
    if (!navigator.geolocation) {
      toast('GPS no disponible en este navegador', 'error');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => mapCtrl.focusPoint(pos.coords.latitude, pos.coords.longitude, 15),
      () => toast('No se pudo obtener ubicación GPS', 'error')
    );
  });

  // Settings
  $('setting-ocr-provider').addEventListener('change', (e) => {
    toggleApiKeyBoxes(e.target.value);
  });

  $('btn-save-settings').addEventListener('click', () => {
    state.settings.defaultCity = $('setting-default-city').value.trim() || 'São Paulo, SP';
    state.settings.avgSpeedKmh = Math.max(15, Number($('setting-avg-speed').value) || 32);
    state.settings.ocrProvider = $('setting-ocr-provider').value;
    state.settings.geminiKey = $('setting-gemini-key').value.trim();
    state.settings.openaiKey = $('setting-openai-key').value.trim();
    state.settings.gmapsKey = $('setting-gmaps-key').value.trim();
    saveState(state);
    renderHeaderAndContext();
    toast('Ajustes guardados localmente', 'success');
  });

  $('btn-save-depot').addEventListener('click', async () => {
    const name = $('new-depot-name').value.trim();
    const address = $('new-depot-address').value.trim();
    if (!name || !address) {
      toast('Completa etiqueta y dirección', 'error');
      return;
    }
    const geo = await geocodeAddress(address, state.settings.defaultCity);
    if (!geo) {
      toast('No se pudo ubicar esa dirección', 'error');
      return;
    }
    state.depots.push({ id: uid('dep'), name, address, lat: geo.lat, lng: geo.lng });
    $('new-depot-name').value = '';
    $('new-depot-address').value = '';
    persistAndRender(false);
    toast(`Base "${name}" guardada`, 'success');
  });

  $('btn-export-backup').addEventListener('click', () => {
    const json = exportBackupJson(state);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `rotaflow-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    toast('Respaldo JSON descargado', 'success');
  });

  $('import-backup-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const imported = parseBackupJson(text);
      state = {
        ...state,
        ...imported,
        settings: { ...state.settings, ...(imported.settings || {}) }
      };
      syncSettingsForm();
      persistAndRender(true);
      toast('Respaldo restaurado correctamente', 'success');
    } catch {
      toast('No se pudo leer el archivo JSON', 'error');
    }
    e.target.value = '';
  });

  $('btn-reset-all').addEventListener('click', () => {
    if (!confirm('¿Restablecer todos los pedidos, zonas y memoria de tráfico a valores iniciales?')) return;
    clearAllState();
    location.reload();
  });
}

function startMapPick(mode, message) {
  mapCtrl.setPickMode(mode);
  $('map-pick-text').textContent = message;
  $('map-pick-banner').classList.remove('hidden');
  if (window.innerWidth <= 900) {
    document.querySelector('.workspace').dataset.mobileView = 'map';
    mapCtrl.invalidate();
  }
}

// --- OCR HANDLER ---
async function handleImagesUpload(files) {
  const progCard = $('ocr-progress-card');
  const progBar = $('ocr-progress-bar');
  const progPct = $('ocr-progress-pct');
  const statusLbl = $('ocr-status-label');
  const statusDet = $('ocr-status-detail');

  progCard.classList.remove('hidden');
  const foundAddresses = [];
  const rawChunks = [];
  pendingOcrThumbs = [];
  let usedEngine = 'Tesseract.js (por+spa)';

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const thumb = await fileToThumbUrl(file);
    if (thumb) pendingOcrThumbs.push(thumb);

    statusDet.textContent = `Imagen ${i + 1} de ${files.length}: ${file.name || 'captura'}`;
    try {
      const res = await extractAddressesFromImage(file, state.settings, ({ label, pct }) => {
        statusLbl.textContent = label;
        const overall = Math.round(((i + pct / 100) / files.length) * 100);
        progBar.style.width = `${overall}%`;
        progPct.textContent = `${overall}%`;
      });
      usedEngine = res.engine;
      if (res.rawText) rawChunks.push(`--- ${file.name || `Captura ${i + 1}`} ---\n${res.rawText.trim()}`);
      foundAddresses.push(...res.candidates);
    } catch (err) {
      toast(`Error en ${file.name || 'imagen'}: ${err.message}`, 'error');
    }
  }

  progCard.classList.add('hidden');
  progBar.style.width = '0%';

  // Deduplicate across batch
  const seen = new Set();
  pendingOcrCandidates = [];
  for (const a of foundAddresses) {
    const key = a.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (key.length < 6 || seen.has(key)) continue;
    seen.add(key);
    pendingOcrCandidates.push({ text: a, selected: true });
  }

  // Always show review box so user can inspect raw OCR text even if regex missed a noisy screenshot
  $('ocr-raw-text').value = rawChunks.join('\n\n');
  renderOcrReview();
  $('ocr-review-box').classList.remove('hidden');

  if (pendingOcrCandidates.length) {
    toast(`${pendingOcrCandidates.length} dirección(es) detectadas con ${usedEngine}`, 'success');
  } else {
    pendingOcrCandidates.push({ text: '', selected: true });
    renderOcrReview();
    toast('No se detectó una dirección clara; revisa el texto bruto o edítala arriba', 'info');
  }
}

function renderOcrReview() {
  $('ocr-review-count').textContent = String(pendingOcrCandidates.length);
  $('ocr-thumbnails').innerHTML = pendingOcrThumbs
    .map((src) => `<img src="${src}" alt="Captura analizada" />`)
    .join('');
  const list = $('ocr-candidates-list');
  list.innerHTML = '';
  pendingOcrCandidates.forEach((cand, idx) => {
    const row = document.createElement('div');
    row.className = 'candidate-item';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = cand.selected;
    cb.addEventListener('change', () => {
      pendingOcrCandidates[idx].selected = cb.checked;
    });

    const input = document.createElement('input');
    input.type = 'text';
    input.value = cand.text;
    input.placeholder = 'Edita o completa la dirección (Rua/Av., nº, CEP)...';
    input.addEventListener('input', () => {
      pendingOcrCandidates[idx].text = input.value;
    });

    row.append(cb, input);
    list.appendChild(row);
  });
}

async function addSelectedOcrCandidates() {
  const chosen = pendingOcrCandidates
    .filter((c) => c.selected && cleanAddressString(c.text).length >= 5)
    .map((c) => cleanAddressString(c.text));
  if (!chosen.length) {
    toast('Selecciona al menos una dirección válida', 'error');
    return;
  }

  $('ocr-review-box').classList.add('hidden');
  pendingOcrCandidates = [];
  pendingOcrThumbs = [];
  await addAndGeocodeAddresses(chosen, 'ocr');
}

async function addManualAddresses() {
  const raw = $('manual-address-input').value.trim();
  if (!raw) return;
  const lines = raw
    .split(/\r?\n/)
    .map((l) => cleanAddressString(l))
    .filter((l) => l.length >= 5);
  if (!lines.length) return;
  $('manual-address-input').value = '';
  await addAndGeocodeAddresses(lines, 'manual');
}

async function addAndGeocodeAddresses(addresses, source = 'manual') {
  const created = addresses.map((address) => ({
    id: uid('ord'),
    address,
    cep: extractCep(address),
    lat: null,
    lng: null,
    provider: null,
    source,
    delivered: false,
    actualMin: null
  }));
  state.orders.push(...created);
  state.routeResult = null;
  lastMatrixCache = null;
  persistAndRender(false);

  toast(`Ubicando ${created.length} dirección(es) en el mapa...`, 'info');
  let okCount = 0;
  for (const ord of created) {
    const geo = await geocodeAddress(ord.address, state.settings.defaultCity);
    if (geo) {
      ord.lat = geo.lat;
      ord.lng = geo.lng;
      ord.cep = ord.cep || geo.cep;
      ord.provider = geo.provider;
      okCount++;
    }
    saveState(state);
    renderOrders();
    mapCtrl.render(state, false);
  }

  mapCtrl.fitAll();
  toast(
    okCount === created.length
      ? `${okCount} dirección(es) ubicadas en el mapa`
      : `${okCount}/${created.length} ubicadas. Edita las pendientes si hace falta.`,
    okCount > 0 ? 'success' : 'error'
  );
}

async function geocodeMissingOrders() {
  const missing = state.orders.filter((o) => typeof o.lat !== 'number');
  if (!missing.length) {
    toast('Todos los pedidos ya están ubicados en el mapa', 'info');
    return;
  }
  toast(`Reubicando ${missing.length} pedido(s)...`, 'info');
  for (const ord of missing) {
    const geo = await geocodeAddress(ord.address, state.settings.defaultCity);
    if (geo) {
      ord.lat = geo.lat;
      ord.lng = geo.lng;
      ord.cep = ord.cep || geo.cep;
      ord.provider = geo.provider;
    }
  }
  persistAndRender(true);
}

async function geocodeDepotInput(which) {
  const input = $(which === 'start' ? 'start-address-input' : 'end-address-input');
  const addr = input.value.trim();
  if (!addr) return;
  toast('Ubicando dirección...', 'info');
  const geo = await geocodeAddress(addr, state.settings.defaultCity);
  if (!geo) {
    toast('No se encontró esa dirección. Prueba agregando barrio o CEP.', 'error');
    return;
  }
  const obj = { address: addr, lat: geo.lat, lng: geo.lng, label: which === 'start' ? 'A' : 'B' };
  if (which === 'start') {
    state.startPoint = obj;
  } else {
    state.endPoint = obj;
  }
  state.routeResult = null;
  lastMatrixCache = null;
  persistAndRender(true);
  toast(which === 'start' ? 'Punto de partida ubicado' : 'Punto final ubicado', 'success');
}

function useGpsForStart() {
  if (!navigator.geolocation) {
    toast('GPS no disponible', 'error');
    return;
  }
  toast('Obteniendo ubicación GPS...', 'info');
  navigator.geolocation.getCurrentPosition(
    async (pos) => {
      const addr = await reverseGeocode(pos.coords.latitude, pos.coords.longitude);
      state.startPoint = {
        address: addr,
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        label: 'A'
      };
      $('start-address-input').value = addr;
      persistAndRender(true);
      toast('Ubicación GPS fijada como salida', 'success');
    },
    () => toast('Permiso de ubicación denegado', 'error')
  );
}

// --- DEMO DATA (São Paulo real coordinates) ---
function loadSaoPauloDemo() {
  state.startPoint = {
    address: 'Av. Paulista, 1578 - Bela Vista, São Paulo - SP, 01310-200',
    lat: -23.561414,
    lng: -46.655881,
    label: 'A'
  };
  state.endPoint = {
    address: 'Av. Brigadeiro Faria Lima, 3477 - Itaim Bibi, São Paulo - SP, 04538-133',
    lat: -23.58684,
    lng: -46.68198,
    label: 'B'
  };
  state.orders = [
    { id: uid('ord'), address: 'Rua Oscar Freire, 900 - Jardins, São Paulo - SP', cep: '01426-000', lat: -23.56168, lng: -46.66996, provider: 'Demo SP', source: 'demo', delivered: false },
    { id: uid('ord'), address: 'Rua dos Pinheiros, 870 - Pinheiros, São Paulo - SP', cep: '05422-001', lat: -23.56569, lng: -46.68734, provider: 'Demo SP', source: 'demo', delivered: false },
    { id: uid('ord'), address: 'Av. Ibirapuera, 3103 - Moema, São Paulo - SP', cep: '04029-902', lat: -23.61057, lng: -46.66651, provider: 'Demo SP', source: 'demo', delivered: false },
    { id: uid('ord'), address: 'Rua Joaquim Floriano, 466 - Itaim Bibi, São Paulo - SP', cep: '04534-002', lat: -23.58182, lng: -46.67367, provider: 'Demo SP', source: 'demo', delivered: false },
    { id: uid('ord'), address: 'Rua da Consolação, 2400 - Consolação, São Paulo - SP', cep: '01416-000', lat: -23.55532, lng: -46.66126, provider: 'Demo SP', source: 'demo', delivered: false },
    { id: uid('ord'), address: 'Praça da Sé, s/n - Sé, São Paulo - SP', cep: '01001-000', lat: -23.55031, lng: -46.6342, provider: 'Demo SP', source: 'demo', delivered: false },
    { id: uid('ord'), address: 'Av. Eng. Luís Carlos Berrini, 105 - Cidade Monções, SP', cep: '04571-000', lat: -23.60044, lng: -46.69546, provider: 'Demo SP', source: 'demo', delivered: false }
  ];
  state.schedule.day = 5; // Viernes
  state.schedule.time = '17:30'; // Pico crítico demo
  state.routeResult = null;
  lastMatrixCache = null;

  syncScheduleInputs();
  persistAndRender(true);
  toast('Ejemplo de São Paulo cargado (7 entregas + pico de viernes)', 'success');
  switchTab('route');
}

// --- OPTIMIZATION ENGINE ---
function buildRoutingNodes() {
  const validOrders = state.orders.filter((o) => typeof o.lat === 'number' && typeof o.lng === 'number');
  if (!state.startPoint || !validOrders.length) return null;

  const nodes = [
    { id: '__start__', label: 'A', address: state.startPoint.address, lat: state.startPoint.lat, lng: state.startPoint.lng },
    ...validOrders.map((o, i) => ({
      id: o.id,
      label: String(i + 1),
      address: o.address,
      lat: o.lat,
      lng: o.lng
    }))
  ];
  const startIdx = 0;
  const stopIndices = validOrders.map((_, i) => i + 1);
  let endIdx = null;
  if (state.routeMode === 'roundtrip') {
    endIdx = startIdx;
  } else if (state.routeMode === 'fixed_end' && state.endPoint) {
    nodes.push({ id: '__end__', label: 'B', address: state.endPoint.address, lat: state.endPoint.lat, lng: state.endPoint.lng });
    endIdx = nodes.length - 1;
  }
  return { nodes, startIdx, endIdx, stopIndices, validOrders };
}

async function rebuildMatrixCacheQuietly() {
  const pack = buildRoutingNodes();
  if (!pack) return;
  const { distKm, baseMin, source } = await buildCostMatrix(pack.nodes, state.settings.avgSpeedKmh);
  const orderIndices = state.routeResult?.orderIds
    ? state.routeResult.orderIds
        .map((id) => pack.nodes.findIndex((n) => n.id === id))
        .filter((idx) => idx > 0 && idx < pack.nodes.length)
    : pack.stopIndices;
  lastMatrixCache = { ...pack, distKm, baseMin, source, orderIndices };
}

async function optimizeCurrentRoute() {
  if (!state.startPoint) {
    toast('Define y ubica primero el punto de partida', 'error');
    $('start-address-input').focus();
    return;
  }
  if (state.routeMode === 'fixed_end' && !state.endPoint) {
    toast('Ubica el punto final fijo o cambia a "Final en ruta"', 'error');
    $('end-address-input').focus();
    return;
  }
  const pack = buildRoutingNodes();
  if (!pack) {
    toast('Agrega y ubica al menos un pedido en el mapa', 'error');
    switchTab('orders');
    return;
  }

  const btn = $('btn-optimize-route');
  const prevHtml = btn.innerHTML;
  btn.disabled = true;
  btn.textContent = 'Optimizando con tráfico...';

  try {
    const { distKm, baseMin, source } = await buildCostMatrix(pack.nodes, state.settings.avgSpeedKmh);
    const bestOrderIndices = solveTspOrder({
      stopIndices: pack.stopIndices,
      startIdx: pack.startIdx,
      endIdx: pack.endIdx,
      nodes: pack.nodes,
      distKm,
      baseMin,
      trafficMatrix: state.trafficMatrix,
      zones: state.zones,
      day: state.schedule.day,
      startTimeHHMM: state.schedule.time,
      serviceMinutes: state.settings.serviceMinutes,
      useTraffic: state.settings.useTraffic
    });

    // Compare vs original unoptimized order
    const originalEval = evaluateSequence({
      orderIndices: pack.stopIndices,
      startIdx: pack.startIdx,
      endIdx: pack.endIdx,
      nodes: pack.nodes,
      distKm,
      baseMin,
      trafficMatrix: state.trafficMatrix,
      zones: state.zones,
      day: state.schedule.day,
      startTimeHHMM: state.schedule.time,
      serviceMinutes: state.settings.serviceMinutes,
      useTraffic: state.settings.useTraffic
    });

    const evaluated = evaluateSequence({
      orderIndices: bestOrderIndices,
      startIdx: pack.startIdx,
      endIdx: pack.endIdx,
      nodes: pack.nodes,
      distKm,
      baseMin,
      trafficMatrix: state.trafficMatrix,
      zones: state.zones,
      day: state.schedule.day,
      startTimeHHMM: state.schedule.time,
      serviceMinutes: state.settings.serviceMinutes,
      useTraffic: state.settings.useTraffic
    });

    btn.textContent = 'Trazando calles...';
    evaluated.legs = await fetchRouteGeometries(evaluated.legs);

    const savedMin = Math.max(0, originalEval.totalTrafficMin - evaluated.totalTrafficMin);
    const savedKm = Math.max(0, Number((originalEval.totalDistKm - evaluated.totalDistKm).toFixed(1)));

    state.routeResult = {
      ...evaluated,
      source,
      savedMin,
      savedKm,
      orderIds: bestOrderIndices.map((idx) => pack.nodes[idx].id)
    };
    lastMatrixCache = { ...pack, distKm, baseMin, source, orderIndices: bestOrderIndices };

    persistAndRender(true);
    toast(
      savedMin > 0
        ? `Ruta optimizada (${source}) · ahorras ${savedMin} min y ${savedKm} km`
        : `Ruta optimizada (${source}) lista para navegar`,
      'success'
    );
  } catch (err) {
    toast(`Error al optimizar: ${err.message}`, 'error');
  } finally {
    btn.disabled = false;
    btn.innerHTML = prevHtml;
  }
}

async function reEvaluateExistingRoute() {
  if (!state.routeResult || !lastMatrixCache) return;
  const pack = buildRoutingNodes();
  if (!pack) return;
  const orderIndices = (state.routeResult.orderIds || [])
    .map((id) => pack.nodes.findIndex((n) => n.id === id))
    .filter((i) => i > 0 && i < pack.nodes.length);
  if (orderIndices.length !== pack.stopIndices.length) return;

  // Rebuild matrix if mode changed start/end nodes
  let { distKm, baseMin, source } = lastMatrixCache;
  if (lastMatrixCache.nodes.length !== pack.nodes.length) {
    const rebuilt = await buildCostMatrix(pack.nodes, state.settings.avgSpeedKmh);
    distKm = rebuilt.distKm;
    baseMin = rebuilt.baseMin;
    source = rebuilt.source;
  }

  const ev = evaluateSequence({
    orderIndices,
    startIdx: pack.startIdx,
    endIdx: pack.endIdx,
    nodes: pack.nodes,
    distKm,
    baseMin,
    trafficMatrix: state.trafficMatrix,
    zones: state.zones,
    day: state.schedule.day,
    startTimeHHMM: state.schedule.time,
    serviceMinutes: state.settings.serviceMinutes,
    useTraffic: state.settings.useTraffic
  });

  // Keep existing geometry when topology unchanged
  const oldLegs = state.routeResult.legs || [];
  ev.legs = ev.legs.map((leg, i) => {
    const match = oldLegs.find((ol) => ol.fromId === leg.fromId && ol.toId === leg.toId);
    return match ? { ...leg, geometry: match.geometry } : leg;
  });

  state.routeResult = {
    ...ev,
    source,
    savedMin: state.routeResult.savedMin || 0,
    savedKm: state.routeResult.savedKm || 0,
    orderIds: orderIndices.map((idx) => pack.nodes[idx].id)
  };
  lastMatrixCache = { ...pack, distKm, baseMin, source, orderIndices };
}

async function moveSequenceItem(pos, delta) {
  if (!state.routeResult || !lastMatrixCache) return;
  const ids = [...state.routeResult.orderIds];
  const target = pos + delta;
  if (target < 0 || target >= ids.length) return;
  [ids[pos], ids[target]] = [ids[target], ids[pos]];
  state.routeResult.orderIds = ids;

  const pack = buildRoutingNodes();
  if (!pack) return;
  const orderIndices = ids
    .map((id) => pack.nodes.findIndex((n) => n.id === id))
    .filter((i) => i > 0);
  const ev = evaluateSequence({
    orderIndices,
    startIdx: pack.startIdx,
    endIdx: pack.endIdx,
    nodes: pack.nodes,
    distKm: lastMatrixCache.distKm,
    baseMin: lastMatrixCache.baseMin,
    trafficMatrix: state.trafficMatrix,
    zones: state.zones,
    day: state.schedule.day,
    startTimeHHMM: state.schedule.time,
    serviceMinutes: state.settings.serviceMinutes,
    useTraffic: state.settings.useTraffic
  });
  ev.legs = await fetchRouteGeometries(ev.legs);
  state.routeResult = { ...state.routeResult, ...ev, orderIds: ids };
  lastMatrixCache.orderIndices = orderIndices;
  persistAndRender(false);
}

// --- TRAFFIC LEARNING LOGS ---
function saveRouteLog() {
  if (!state.routeResult) return;
  const defaultActual = String(state.routeResult.totalTrafficMin);
  const input = prompt(
    `¿Cuántos minutos reales de conducción tardó esta ruta?\n(Estimación actual: ${defaultActual} min · base sin tráfico: ${state.routeResult.totalBaseMin} min)`,
    defaultActual
  );
  if (input === null) return;
  const actualMin = Number(input);
  if (!isFinite(actualMin) || actualMin <= 0) {
    toast('Ingresa un tiempo válido en minutos', 'error');
    return;
  }
  const baseMin = Math.max(1, state.routeResult.totalBaseMin);
  const observedMult = Number((actualMin / baseMin).toFixed(2));
  const hour = Math.floor(timeToMinutes(state.schedule.time) / 60);

  state.logs.unshift({
    id: uid('log'),
    date: new Date().toLocaleDateString('es-ES'),
    day: state.schedule.day,
    hour,
    time: state.schedule.time,
    stops: state.routeResult.orderIds.length,
    distKm: state.routeResult.totalDistKm,
    estMin: state.routeResult.totalTrafficMin,
    actualMin: Math.round(actualMin),
    observedMult
  });
  if (state.logs.length > 60) state.logs.pop();
  persistAndRender(false);
  toast(`Registro guardado (factor real ${observedMult}×). Puedes calibrar tu memoria en Tráfico.`, 'success');
}

// --- RENDERERS ---
function syncSettingsForm() {
  $('setting-default-city').value = state.settings.defaultCity || 'São Paulo, SP';
  $('setting-avg-speed').value = state.settings.avgSpeedKmh || 32;
  $('setting-ocr-provider').value = state.settings.ocrProvider || 'tesseract';
  $('setting-gemini-key').value = state.settings.geminiKey || '';
  $('setting-openai-key').value = state.settings.openaiKey || '';
  $('setting-gmaps-key').value = state.settings.gmapsKey || '';
  toggleApiKeyBoxes(state.settings.ocrProvider || 'tesseract');
}

function toggleApiKeyBoxes(provider) {
  $('setting-gemini-wrap').classList.toggle('hidden', provider !== 'gemini');
  $('setting-openai-wrap').classList.toggle('hidden', provider !== 'openai');
  const chipLabels = {
    tesseract: 'OCR Local',
    gemini: 'Gemini Vision',
    openai: 'OpenAI Vision'
  };
  $('ocr-engine-chip').textContent = chipLabels[provider] || 'OCR Local';
}

function syncScheduleInputs() {
  $('route-day-select').value = String(state.schedule.day);
  $('route-time-input').value = state.schedule.time;
  $('chart-day-select').value = String(state.schedule.day);
  $('service-minutes-input').value = String(state.settings.serviceMinutes ?? 4);
  $('use-traffic-toggle').checked = state.settings.useTraffic !== false;
}

function renderAll(autoFitMap = false) {
  renderHeaderAndContext();
  renderOrders();
  renderDepotControls();
  renderRouteModeUi();
  renderRouteResults();
  renderHeatmap();
  renderDepartureChart();
  renderZones();
  renderLogs();
  renderDepotsSettings();
  mapCtrl.render(state, autoFitMap);
}

function renderHeaderAndContext() {
  const minOfDay = timeToMinutes(state.schedule.time);
  const info = getTrafficMultiplierAt(state.trafficMatrix, state.schedule.day, minOfDay);

  $('header-traffic-dot').style.background = info.color;
  $('header-schedule-text').textContent = `${DAY_SHORT[state.schedule.day]} · ${state.schedule.time}`;
  $('header-traffic-mult').textContent = `${info.mult.toFixed(1)}×`;

  $('route-traffic-dot').style.background = info.color;
  $('route-traffic-summary').textContent = `${DAY_NAMES[state.schedule.day]} ${state.schedule.time} — ${info.label} (${info.mult}×)`;

  $('badge-orders-count').textContent = String(state.orders.length);
  $('orders-total-label').textContent = String(state.orders.length);
  $('orders-footer-cta').classList.toggle('hidden', state.orders.length === 0);
}

function renderOrders() {
  const list = $('orders-list');
  if (!state.orders.length) {
    list.innerHTML = `<div class="empty-state">Aún no tienes pedidos.<br/>Sube capturas de pantalla, pega con <b>Ctrl+V</b> o prueba <b>Cargar ejemplo SP</b>.</div>`;
    return;
  }

  list.innerHTML = '';
  state.orders.forEach((ord, idx) => {
    const card = document.createElement('div');
    card.className = 'order-card';
    const hasCoords = typeof ord.lat === 'number';
    const pillClass = hasCoords ? 'ok' : 'warn';
    const pillText = hasCoords ? (ord.provider || 'Ubicado') : 'Pendiente ubicar';

    card.innerHTML = `
      <div class="order-num">${idx + 1}</div>
      <div class="order-body">
        <div class="order-addr">${escapeHtml(ord.address)}</div>
        <div class="order-meta">
          <span class="status-pill ${pillClass}">${escapeHtml(pillText)}</span>
          ${ord.cep ? `<span class="mono">CEP ${escapeHtml(ord.cep)}</span>` : ''}
          ${ord.source === 'ocr' ? '<span>· Desde captura</span>' : ''}
        </div>
      </div>
      <div class="order-actions">
        ${hasCoords ? `<button type="button" class="mini-icon-btn" data-act="focus" title="Ver en mapa">◎</button>` : ''}
        <button type="button" class="mini-icon-btn" data-act="edit" title="Editar dirección">✎</button>
        <button type="button" class="mini-icon-btn del" data-act="del" title="Eliminar">✕</button>
      </div>
    `;

    card.querySelector('[data-act="focus"]')?.addEventListener('click', () => {
      if (window.innerWidth <= 900) {
        document.querySelector('.workspace').dataset.mobileView = 'map';
        mapCtrl.invalidate();
      }
      mapCtrl.focusPoint(ord.lat, ord.lng, 16);
    });
    card.querySelector('[data-act="edit"]').addEventListener('click', async () => {
      const next = prompt('Editar dirección del pedido:', ord.address);
      if (!next || next.trim() === ord.address) return;
      ord.address = cleanAddressString(next);
      ord.cep = extractCep(ord.address);
      ord.lat = null;
      ord.lng = null;
      state.routeResult = null;
      persistAndRender(false);
      const geo = await geocodeAddress(ord.address, state.settings.defaultCity);
      if (geo) {
        ord.lat = geo.lat;
        ord.lng = geo.lng;
        ord.provider = geo.provider;
        toast('Dirección actualizada y ubicada', 'success');
      } else {
        toast('Dirección guardada, pero no se pudo geolocalizar aún', 'info');
      }
      persistAndRender(true);
    });
    card.querySelector('[data-act="del"]').addEventListener('click', () => {
      state.orders = state.orders.filter((o) => o.id !== ord.id);
      state.routeResult = null;
      lastMatrixCache = null;
      persistAndRender(false);
    });

    list.appendChild(card);
  });
}

function renderDepotControls() {
  if (state.startPoint) {
    if (!$('start-address-input').value || $('start-address-input').value !== state.startPoint.address) {
      $('start-address-input').value = state.startPoint.address;
    }
    $('start-status-badge').className = 'status-pill ok';
    $('start-status-badge').textContent = 'Ubicado';
  } else {
    $('start-status-badge').className = 'status-pill muted';
    $('start-status-badge').textContent = 'Sin ubicar';
  }

  if (state.endPoint) {
    if (!$('end-address-input').value || $('end-address-input').value !== state.endPoint.address) {
      $('end-address-input').value = state.endPoint.address;
    }
    $('end-status-badge').className = 'status-pill ok';
    $('end-status-badge').textContent = 'Ubicado';
  } else {
    $('end-status-badge').className = 'status-pill muted';
    $('end-status-badge').textContent = 'Sin ubicar';
  }

  const optionsHtml = `<option value="">Bases frecuentes...</option>` +
    state.depots.map((d) => `<option value="${escapeHtml(d.id)}">${escapeHtml(d.name)}</option>`).join('');
  $('start-depot-select').innerHTML = optionsHtml;
  $('end-depot-select').innerHTML = optionsHtml;
}

function renderRouteModeUi() {
  document.querySelectorAll('.mode-card').forEach((c) => {
    const active = c.dataset.mode === state.routeMode;
    c.classList.toggle('active', active);
    c.setAttribute('aria-checked', String(active));
  });
  $('fixed-end-box').classList.toggle('hidden', state.routeMode !== 'fixed_end');
}

function renderRouteResults() {
  const sec = $('route-results-section');
  const hud = $('map-route-hud');
  const r = state.routeResult;

  if (!r || !r.legs?.length) {
    sec.classList.add('hidden');
    hud.classList.add('hidden');
    return;
  }

  sec.classList.remove('hidden');
  hud.classList.remove('hidden');

  const modeLabel =
    state.routeMode === 'roundtrip'
      ? 'Volver al inicio'
      : state.routeMode === 'fixed_end'
        ? 'Final fijo'
        : 'Final en ruta';

  $('hud-mode').textContent = modeLabel;
  $('hud-dist').textContent = `${r.totalDistKm} km`;
  $('hud-time').textContent = `${r.totalDurationMin} min`;

  $('routing-source-badge').textContent = r.source || 'Estimación';
  $('routing-source-badge').className = `status-pill ${r.source === 'OSRM real' ? 'ok' : 'warn'}`;
  $('res-distance').textContent = `${r.totalDistKm} km`;
  $('res-duration-traffic').textContent = `${r.totalTrafficMin} min`;
  $('res-finish-time').textContent = r.finishTime;

  const extraTraffic = Math.max(0, r.totalTrafficMin - r.totalBaseMin);
  const parts = [`Conducción base: ${r.totalBaseMin} min`, `+${extraTraffic} min por tráfico`, `+${r.totalServiceMin} min en paradas`];
  if (r.savedMin > 0) parts.push(`Ahorro vs orden inicial: ${r.savedMin} min`);
  $('res-comparison-note').textContent = parts.join(' · ');

  // Google Maps route URLs
  const gmUrls = buildGoogleMapsUrls(r);
  const navSvg = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="3 11 22 2 13 21 11 13 3 11"/></svg>`;
  $('gmaps-links-container').innerHTML = gmUrls
    .map(
      (m) =>
        `<a class="gmaps-link-btn" href="${escapeHtml(m.url)}" target="_blank" rel="noopener">${navSvg}<span>${escapeHtml(m.label)}</span></a>`
    )
    .join('');

  // Sequence cards
  const seqList = $('route-sequence-list');
  seqList.innerHTML = '';

  // Start row
  const startLi = document.createElement('li');
  startLi.className = 'seq-item';
  startLi.innerHTML = `
    <div class="seq-top">
      <div class="seq-marker start">A</div>
      <div class="seq-main">
        <div class="seq-title">${escapeHtml(r.legs[0].from.address)}</div>
        <div class="seq-leg-info"><span>Salida · <b class="mono">${r.startTime}</b></span></div>
      </div>
    </div>
  `;
  seqList.appendChild(startLi);

  r.legs.forEach((leg, i) => {
    const order = state.orders.find((o) => o.id === leg.toId);
    const isEnd = leg.isReturn;
    const li = document.createElement('li');
    li.className = `seq-item${order?.delivered ? ' delivered' : ''}`;

    const badgeStyle = `background:${leg.color}22; color:${leg.color}; border:1px solid ${leg.color}55;`;
    const zonesBadge = leg.matchedZones?.length
      ? `<span class="status-pill warn">⚠ ${escapeHtml(leg.matchedZones[0])}</span>`
      : '';

    li.innerHTML = `
      <div class="seq-top">
        <div class="seq-marker ${isEnd ? 'end' : ''}">${isEnd ? 'B' : i + 1}</div>
        <div class="seq-main">
          <div class="seq-title">${isEnd ? (state.routeMode === 'roundtrip' ? 'Regreso al inicio: ' : 'Punto final: ') : ''}${escapeHtml(leg.to.address)}</div>
          <div class="seq-leg-info">
            <span class="mono">${leg.arrivalTime}</span>
            <span>· ${leg.distKm} km · ${leg.trafficMin} min</span>
            <span class="status-pill" style="${badgeStyle}">${escapeHtml(leg.trafficLabel)} ${leg.mult}×</span>
            ${zonesBadge}
          </div>
        </div>
      </div>
      <div class="seq-bottom">
        <div class="nav-links">
          <a class="nav-chip" href="${buildWazeUrl(leg.to)}" target="_blank" rel="noopener">Waze</a>
          <a class="nav-chip" href="${buildGoogleMapsStopUrl(leg.to)}" target="_blank" rel="noopener">Maps</a>
          ${!isEnd && order ? `<button type="button" class="nav-chip" data-act="toggle-done">${order.delivered ? '✓ Entregado' : 'Marcar entregado'}</button>` : ''}
        </div>
        ${!isEnd ? `
        <div class="reorder-btns">
          <button type="button" class="mini-icon-btn" data-act="up" ${i === 0 ? 'disabled' : ''} title="Subir">↑</button>
          <button type="button" class="mini-icon-btn" data-act="down" ${i >= r.orderIds.length - 1 ? 'disabled' : ''} title="Bajar">↓</button>
        </div>` : ''}
      </div>
    `;

    li.querySelector('[data-act="toggle-done"]')?.addEventListener('click', () => {
      if (!order) return;
      order.delivered = !order.delivered;
      persistAndRender(false);
    });
    li.querySelector('[data-act="up"]')?.addEventListener('click', () => moveSequenceItem(i, -1));
    li.querySelector('[data-act="down"]')?.addEventListener('click', () => moveSequenceItem(i, 1));
    seqList.appendChild(li);
  });
}

function renderDepartureChart() {
  const day = Number($('chart-day-select').value);
  const pack = lastMatrixCache || null;
  const rows = predictRouteByHour({
    day,
    matrix: state.trafficMatrix,
    zones: state.zones,
    routeResult: state.routeResult,
    nodes: pack?.nodes,
    distKm: pack?.distKm,
    baseMin: pack?.baseMin,
    orderIndices: pack?.orderIndices,
    startIdx: pack?.startIdx ?? 0,
    endIdx: pack?.endIdx ?? null,
    serviceMinutes: state.settings.serviceMinutes
  });

  const maxMin = Math.max(...rows.map((r) => r.durationMin), 1);
  const best = rows.reduce((a, b) => (b.durationMin < a.durationMin ? b : a), rows[0]);
  const worst = rows.reduce((a, b) => (b.durationMin > a.durationMin ? b : a), rows[0]);
  const selectedHour = Math.floor(timeToMinutes(state.schedule.time) / 60);

  $('best-window-summary').textContent = state.routeResult
    ? `Para tu ruta del ${DAY_NAMES[day]}: mejor salida a las ${String(best.hour).padStart(2, '0')}:00 (~${best.durationMin} min). Pico máximo: ${String(worst.hour).padStart(2, '0')}:00 (~${worst.durationMin} min).`
    : `Perfil guardado del ${DAY_NAMES[day]}: más fluido a las ${String(best.hour).padStart(2, '0')}:00 (${best.mult}×) y mayor pico a las ${String(worst.hour).padStart(2, '0')}:00 (${worst.mult}×). Toca una barra para fijar hora.`;

  const container = $('departure-chart');
  container.innerHTML = '';
  rows.forEach((row) => {
    const pct = Math.max(14, Math.round((row.durationMin / maxMin) * 82));
    const color =
      row.mult < 1.15 ? 'var(--lvl-0)' : row.mult < 1.46 ? 'var(--lvl-1)' : row.mult < 1.88 ? 'var(--lvl-2)' : 'var(--lvl-3)';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `chart-bar-wrap${day === state.schedule.day && row.hour === selectedHour ? ' selected' : ''}`;
    btn.title = `${String(row.hour).padStart(2, '0')}:00 — ${row.durationMin} min (${row.mult}×)`;
    btn.innerHTML = `
      <div class="chart-bar" style="height:${pct}px; background:${color};"></div>
      <span class="chart-lbl">${String(row.hour).padStart(2, '0')}</span>
    `;
    btn.addEventListener('click', () => {
      state.schedule.day = day;
      state.schedule.time = `${String(row.hour).padStart(2, '0')}:00`;
      syncScheduleInputs();
      reEvaluateExistingRoute();
      persistAndRender(false);
      toast(`Salida fijada: ${DAY_SHORT[day]} ${state.schedule.time}`, 'success');
    });
    container.appendChild(btn);
  });
}

function renderHeatmap() {
  const grid = $('traffic-heatmap');
  grid.innerHTML = '';

  const curHour = Math.floor(timeToMinutes(state.schedule.time) / 60);

  // Header row (blank + 0..23)
  const corner = document.createElement('div');
  corner.className = 'hm-head';
  grid.appendChild(corner);
  for (let h = 0; h < 24; h++) {
    const hd = document.createElement('div');
    hd.className = 'hm-head';
    hd.textContent = h % 3 === 0 ? String(h).padStart(2, '0') : '';
    grid.appendChild(hd);
  }

  DISPLAY_DAYS.forEach((day) => {
    const lbl = document.createElement('div');
    lbl.className = 'hm-day';
    lbl.textContent = DAY_SHORT[day];
    grid.appendChild(lbl);

    for (let h = 0; h < 24; h++) {
      const lvl = state.trafficMatrix[day]?.[h] ?? 0;
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = `hm-cell lvl-${lvl}${day === state.schedule.day && h === curHour ? ' now-slot' : ''}`;
      cell.title = `${DAY_NAMES[day]} ${String(h).padStart(2, '0')}:00 — ${TRAFFIC_LEVELS[lvl].label} (${TRAFFIC_LEVELS[lvl].mult}×)`;

      const paint = () => {
        state.trafficMatrix[day][h] = activeBrushLevel;
        cell.className = `hm-cell lvl-${activeBrushLevel}${day === state.schedule.day && h === curHour ? ' now-slot' : ''}`;
        cell.title = `${DAY_NAMES[day]} ${String(h).padStart(2, '0')}:00 — ${TRAFFIC_LEVELS[activeBrushLevel].label} (${TRAFFIC_LEVELS[activeBrushLevel].mult}×)`;
      };

      cell.addEventListener('mousedown', (e) => {
        e.preventDefault();
        isPaintingHeatmap = true;
        paint();
      });
      cell.addEventListener('mouseenter', () => {
        if (isPaintingHeatmap) paint();
      });
      cell.addEventListener('click', () => {
        paint();
        reEvaluateExistingRoute();
        saveState(state);
        renderHeaderAndContext();
        renderDepartureChart();
      });

      grid.appendChild(cell);
    }
  });
}

function renderZones() {
  const list = $('zones-list');
  if (!state.zones.length) {
    list.innerHTML = `<div class="empty-state">No hay zonas pico registradas.</div>`;
    return;
  }
  list.innerHTML = '';
  state.zones.forEach((z) => {
    const dayStr = (z.days || []).map((d) => DAY_SHORT[d]).join(', ');
    const card = document.createElement('div');
    card.className = 'zone-card';
    card.innerHTML = `
      <div class="zone-info">
        <strong>${escapeHtml(z.name)}</strong>
        <span>${escapeHtml(dayStr)} · ${z.startHour}–${z.endHour} · radio ${z.radiusKm} km · factor <b>${z.mult}×</b></span>
      </div>
      <div class="order-actions">
        <button type="button" class="mini-icon-btn" data-act="focus" title="Ver en mapa">◎</button>
        <button type="button" class="mini-icon-btn del" data-act="del" title="Eliminar">✕</button>
      </div>
    `;
    card.querySelector('[data-act="focus"]').addEventListener('click', () => {
      if (window.innerWidth <= 900) {
        document.querySelector('.workspace').dataset.mobileView = 'map';
        mapCtrl.invalidate();
      }
      mapCtrl.focusPoint(z.lat, z.lng, 13);
    });
    card.querySelector('[data-act="del"]').addEventListener('click', () => {
      state.zones = state.zones.filter((item) => item.id !== z.id);
      reEvaluateExistingRoute();
      persistAndRender(false);
    });
    list.appendChild(card);
  });
}

function renderLogs() {
  const list = $('delivery-logs-list');
  if (!state.logs.length) {
    list.innerHTML = `<div class="empty-state">Todavía no has registrado rutas reales. Usa "Guardar registro" en la pestaña Ruta para entrenar la memoria de tráfico.</div>`;
    return;
  }
  list.innerHTML = '';
  state.logs.slice(0, 12).forEach((log) => {
    const card = document.createElement('div');
    card.className = 'log-card';
    card.innerHTML = `
      <div class="log-info">
        <strong>${DAY_NAMES[log.day]} ${log.time} (${log.stops} paradas · ${log.distKm} km)</strong>
        <span>Estimado ${log.estMin} min → Real <b>${log.actualMin} min</b> · factor ${log.observedMult}× · ${log.date}</span>
      </div>
      <button type="button" class="mini-icon-btn del" data-act="del" title="Eliminar">✕</button>
    `;
    card.querySelector('[data-act="del"]').addEventListener('click', () => {
      state.logs = state.logs.filter((l) => l.id !== log.id);
      persistAndRender(false);
    });
    list.appendChild(card);
  });
}

function renderDepotsSettings() {
  const list = $('depots-list');
  if (!state.depots.length) {
    list.innerHTML = `<div class="empty-state">Sin bases guardadas.</div>`;
    return;
  }
  list.innerHTML = '';
  state.depots.forEach((d) => {
    const card = document.createElement('div');
    card.className = 'depot-card';
    card.innerHTML = `
      <div class="depot-info">
        <strong>${escapeHtml(d.name)}</strong>
        <span>${escapeHtml(d.address)}</span>
      </div>
      <button type="button" class="mini-icon-btn del" data-act="del" title="Eliminar">✕</button>
    `;
    card.querySelector('[data-act="del"]').addEventListener('click', () => {
      state.depots = state.depots.filter((item) => item.id !== d.id);
      persistAndRender(false);
    });
    list.appendChild(card);
  });
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Start!
init();
