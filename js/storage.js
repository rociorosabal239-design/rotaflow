// Persistent storage layer for RotaFlow (localStorage with safe JSON handling)

const STORAGE_KEY = 'rotaflow_state_v1';
const GEOCACHE_KEY = 'rotaflow_geocache_v1';

export const DEFAULT_SETTINGS = {
  theme: 'light',
  defaultCity: 'São Paulo, SP',
  avgSpeedKmh: 32,
  serviceMinutes: 4,
  useTraffic: true,
  ocrProvider: 'tesseract', // 'tesseract' | 'gemini' | 'openai'
  geminiKey: '',
  openaiKey: '',
  gmapsKey: ''
};

export const DEFAULT_DEPOTS = [
  {
    id: 'dep-paulista',
    name: 'Base Bela Vista',
    address: 'Av. Paulista, 1578 - Bela Vista, São Paulo - SP, 01310-200',
    lat: -23.561414,
    lng: -46.655881
  },
  {
    id: 'dep-pinheiros',
    name: 'Centro Pinheiros',
    address: 'Rua dos Pinheiros, 870 - Pinheiros, São Paulo - SP, 05422-001',
    lat: -23.56569,
    lng: -46.68734
  }
];

export function loadState(defaultTrafficMatrix, defaultZones) {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return createInitialState(defaultTrafficMatrix, defaultZones);
    }
    const parsed = JSON.parse(raw);
    return {
      ...createInitialState(defaultTrafficMatrix, defaultZones),
      ...parsed,
      settings: { ...DEFAULT_SETTINGS, ...(parsed.settings || {}) },
      trafficMatrix: parsed.trafficMatrix || defaultTrafficMatrix,
      zones: Array.isArray(parsed.zones) ? parsed.zones : defaultZones,
      depots: Array.isArray(parsed.depots) ? parsed.depots : DEFAULT_DEPOTS,
      orders: Array.isArray(parsed.orders) ? parsed.orders : [],
      logs: Array.isArray(parsed.logs) ? parsed.logs : []
    };
  } catch (err) {
    console.warn('Error loading state, using defaults:', err);
    return createInitialState(defaultTrafficMatrix, defaultZones);
  }
}

export function createInitialState(defaultTrafficMatrix, defaultZones) {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(Math.floor(now.getMinutes() / 5) * 5).padStart(2, '0');
  return {
    version: 1,
    settings: { ...DEFAULT_SETTINGS },
    orders: [],
    startPoint: null,
    endPoint: null,
    routeMode: 'roundtrip', // 'roundtrip' | 'open' | 'fixed_end'
    schedule: {
      day: now.getDay(), // 0=Dom .. 6=Sáb
      time: `${hh}:${mm}`
    },
    routeResult: null,
    trafficMatrix: structuredClone(defaultTrafficMatrix),
    zones: structuredClone(defaultZones),
    depots: structuredClone(DEFAULT_DEPOTS),
    logs: []
  };
}

export function saveState(state) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (err) {
    console.warn('Could not persist state:', err);
  }
}

export function clearAllState() {
  localStorage.removeItem(STORAGE_KEY);
  localStorage.removeItem(GEOCACHE_KEY);
}

export function getGeoCache() {
  try {
    return JSON.parse(localStorage.getItem(GEOCACHE_KEY) || '{}');
  } catch {
    return {};
  }
}

export function setGeoCacheEntry(key, value) {
  try {
    const cache = getGeoCache();
    cache[key] = value;
    // Keep cache bounded to 400 entries
    const keys = Object.keys(cache);
    if (keys.length > 400) {
      delete cache[keys[0]];
    }
    localStorage.setItem(GEOCACHE_KEY, JSON.stringify(cache));
  } catch {
    // ignore quota issues
  }
}

export function exportBackupJson(state) {
  const payload = {
    app: 'RotaFlow',
    exportedAt: new Date().toISOString(),
    version: 1,
    data: {
      settings: {
        ...state.settings,
        // Never silently include secrets unless user explicitly wants — mask omitted? Keep user's own local backup safe note
        geminiKey: '',
        openaiKey: '',
        gmapsKey: ''
      },
      trafficMatrix: state.trafficMatrix,
      zones: state.zones,
      depots: state.depots,
      logs: state.logs,
      orders: state.orders,
      startPoint: state.startPoint,
      endPoint: state.endPoint,
      routeMode: state.routeMode
    }
  };
  return JSON.stringify(payload, null, 2);
}

export function parseBackupJson(text) {
  const parsed = JSON.parse(text);
  if (!parsed || !parsed.data) {
    throw new Error('Archivo de respaldo inválido.');
  }
  return parsed.data;
}
