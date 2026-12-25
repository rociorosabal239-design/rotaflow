// Traffic Memory, Weekly Peak-Hour Heatmap, Zone Penalties & Self-Learning

export const DAY_NAMES = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
export const DAY_SHORT = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
// Display order starting Monday
export const DISPLAY_DAYS = [1, 2, 3, 4, 5, 6, 0];

export const TRAFFIC_LEVELS = [
  { level: 0, label: 'Fluido', mult: 1.0, color: '#10b981' },
  { level: 1, label: 'Moderado', mult: 1.28, color: '#f59e0b' },
  { level: 2, label: 'Denso', mult: 1.65, color: '#ea580c' },
  { level: 3, label: 'Pico crítico', mult: 2.15, color: '#dc2626' }
];

// Preset 7x24 matrices indexed by JS getDay() (0=Dom..6=Sáb), values = 0..3
export const TRAFFIC_PRESETS = {
  sp: {
    // Domingo
    0: [0,0,0,0,0,0,0,0,0,0,0,1,1,1,1,0,1,1,2,1,1,0,0,0],
    // Lunes
    1: [0,0,0,0,0,0,1,2,3,3,2,1,2,2,1,1,2,3,3,3,2,1,0,0],
    // Martes
    2: [0,0,0,0,0,0,1,2,3,3,2,1,2,2,1,1,2,3,3,3,2,1,0,0],
    // Miércoles
    3: [0,0,0,0,0,0,1,2,3,2,1,1,2,2,1,1,2,3,3,3,2,1,0,0],
    // Jueves
    4: [0,0,0,0,0,0,1,2,3,3,2,1,2,2,1,2,3,3,3,3,2,1,0,0],
    // Viernes
    5: [0,0,0,0,0,0,1,2,3,3,2,2,2,2,2,2,3,3,3,3,3,2,1,0],
    // Sábado
    6: [0,0,0,0,0,0,0,0,1,1,2,2,2,2,2,1,1,2,2,1,1,1,0,0]
  },
  rio: {
    0: [0,0,0,0,0,0,0,0,0,1,1,1,1,0,0,1,1,2,2,1,0,0,0,0],
    1: [0,0,0,0,0,0,1,2,3,2,1,1,1,1,1,2,2,3,3,2,1,0,0,0],
    2: [0,0,0,0,0,0,1,2,3,2,1,1,1,1,1,2,2,3,3,2,1,0,0,0],
    3: [0,0,0,0,0,0,1,2,3,2,1,1,1,1,1,2,2,3,3,2,1,0,0,0],
    4: [0,0,0,0,0,0,1,2,3,2,1,1,2,1,1,2,3,3,3,2,1,0,0,0],
    5: [0,0,0,0,0,0,1,2,3,2,1,2,2,2,2,2,3,3,3,3,2,1,0,0],
    6: [0,0,0,0,0,0,0,0,1,1,2,2,2,1,1,1,1,1,2,1,1,0,0,0]
  },
  medium: {
    0: [0,0,0,0,0,0,0,0,0,0,0,0,1,0,0,0,0,0,1,0,0,0,0,0],
    1: [0,0,0,0,0,0,0,1,2,1,1,1,2,1,0,0,1,2,2,1,0,0,0,0],
    2: [0,0,0,0,0,0,0,1,2,1,0,1,2,1,0,0,1,2,2,1,0,0,0,0],
    3: [0,0,0,0,0,0,0,1,2,1,0,1,2,1,0,0,1,2,2,1,0,0,0,0],
    4: [0,0,0,0,0,0,0,1,2,1,1,1,2,1,0,0,1,2,2,1,0,0,0,0],
    5: [0,0,0,0,0,0,0,1,2,1,1,1,2,1,1,1,2,3,2,1,1,0,0,0],
    6: [0,0,0,0,0,0,0,0,0,1,1,2,1,1,0,0,0,1,1,0,0,0,0,0]
  },
  light: {
    0: new Array(24).fill(0),
    1: [0,0,0,0,0,0,0,1,1,0,0,0,1,0,0,0,0,1,1,0,0,0,0,0],
    2: [0,0,0,0,0,0,0,1,1,0,0,0,1,0,0,0,0,1,1,0,0,0,0,0],
    3: [0,0,0,0,0,0,0,1,1,0,0,0,1,0,0,0,0,1,1,0,0,0,0,0],
    4: [0,0,0,0,0,0,0,1,1,0,0,0,1,0,0,0,0,1,1,0,0,0,0,0],
    5: [0,0,0,0,0,0,0,1,1,0,0,1,1,0,0,0,1,1,1,1,0,0,0,0],
    6: [0,0,0,0,0,0,0,0,0,0,1,1,0,0,0,0,0,0,0,0,0,0,0,0]
  }
};

export const DEFAULT_ZONES = [
  {
    id: 'zone-paulista',
    name: 'Corredor Av. Paulista / Jardins',
    address: 'Av. Paulista, São Paulo - SP',
    lat: -23.5614,
    lng: -46.6559,
    radiusKm: 1.5,
    days: [1, 2, 3, 4, 5],
    startHour: '17:00',
    endHour: '20:00',
    mult: 1.5,
    active: true
  },
  {
    id: 'zone-tiete',
    name: 'Marginal Tietê (región Ponte Estaiada / Centro)',
    address: 'Marginal Tietê, São Paulo - SP',
    lat: -23.5162,
    lng: -46.6256,
    radiusKm: 2.2,
    days: [1, 2, 3, 4, 5],
    startHour: '07:00',
    endHour: '10:00',
    mult: 1.85,
    active: true
  }
];

export function timeToMinutes(hhmm) {
  const [h, m] = String(hhmm || '08:00').split(':').map(Number);
  return (isNaN(h) ? 8 : h) * 60 + (isNaN(m) ? 0 : m);
}

export function minutesToTime(totalMinutes) {
  const wrapped = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
  const h = Math.floor(wrapped / 60);
  const m = wrapped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function getLevelInfo(level) {
  const idx = Math.max(0, Math.min(3, Math.round(level)));
  return TRAFFIC_LEVELS[idx];
}

export function getTrafficLevelAt(matrix, day, minuteOfDay) {
  const d = ((day % 7) + 7) % 7;
  const h = Math.floor((((minuteOfDay % 1440) + 1440) % 1440) / 60);
  const row = matrix?.[d];
  if (!Array.isArray(row)) return 0;
  return Math.max(0, Math.min(3, Number(row[h]) || 0));
}

export function getTrafficMultiplierAt(matrix, day, minuteOfDay) {
  // Smooth interpolation between current hour and next hour so transitions at :45 feel realistic
  const d = ((day % 7) + 7) % 7;
  const normMin = ((minuteOfDay % 1440) + 1440) % 1440;
  const h = Math.floor(normMin / 60);
  const frac = (normMin % 60) / 60;

  const curLvl = getTrafficLevelAt(matrix, d, normMin);
  const nextMin = (normMin + 60) % 1440;
  const nextDay = normMin + 60 >= 1440 ? (d + 1) % 7 : d;
  const nextLvl = getTrafficLevelAt(matrix, nextDay, nextMin);

  const curMult = TRAFFIC_LEVELS[curLvl].mult;
  const nextMult = TRAFFIC_LEVELS[nextLvl].mult;

  // Weight 75% current hour, 25% smooth lookahead near end of hour
  const mult = frac > 0.5 ? curMult + (nextMult - curMult) * ((frac - 0.5) * 0.5) : curMult;
  return {
    level: curLvl,
    label: TRAFFIC_LEVELS[curLvl].label,
    color: TRAFFIC_LEVELS[curLvl].color,
    mult: Number(mult.toFixed(2))
  };
}

export function levelFromMultiplier(mult) {
  if (mult < 1.14) return 0;
  if (mult < 1.46) return 1;
  if (mult < 1.9) return 2;
  return 3;
}

export function isZoneActiveAt(zone, day, minuteOfDay) {
  if (!zone || zone.active === false) return false;
  if (!Array.isArray(zone.days) || !zone.days.includes(day)) return false;
  const startM = timeToMinutes(zone.startHour);
  const endM = timeToMinutes(zone.endHour);
  const cur = ((minuteOfDay % 1440) + 1440) % 1440;
  if (startM <= endM) {
    return cur >= startM && cur <= endM;
  }
  // Overnight window
  return cur >= startM || cur <= endM;
}

// Compute minimum distance (km) from point P to segment AB using local equirectangular projection
export function pointToSegmentDistanceKm(p, a, b) {
  const cosLat = Math.cos(((a.lat + b.lat) * 0.5 * Math.PI) / 180);
  const kx = 111.32 * cosLat;
  const ky = 110.574;

  const px = (p.lng - a.lng) * kx;
  const py = (p.lat - a.lat) * ky;
  const bx = (b.lng - a.lng) * kx;
  const by = (b.lat - a.lat) * ky;

  const lenSq = bx * bx + by * by;
  let t = 0;
  if (lenSq > 1e-9) {
    t = Math.max(0, Math.min(1, (px * bx + py * by) / lenSq));
  }
  const dx = px - t * bx;
  const dy = py - t * by;
  return Math.sqrt(dx * dx + dy * dy);
}

export function getActiveZonePenalty(fromPt, toPt, zones, day, minuteOfDay) {
  if (!fromPt || !toPt || !Array.isArray(zones) || !zones.length) {
    return { mult: 1.0, matchedZones: [] };
  }
  let maxMult = 1.0;
  const matchedZones = [];
  for (const zone of zones) {
    if (!isZoneActiveAt(zone, day, minuteOfDay)) continue;
    if (typeof zone.lat !== 'number' || typeof zone.lng !== 'number') continue;
    const dKm = pointToSegmentDistanceKm({ lat: zone.lat, lng: zone.lng }, fromPt, toPt);
    if (dKm <= Number(zone.radiusKm || 1.5)) {
      matchedZones.push(zone.name);
      if (Number(zone.mult) > maxMult) {
        maxMult = Number(zone.mult);
      }
    }
  }
  return { mult: maxMult, matchedZones };
}

export function getCombinedTrafficFactor(fromPt, toPt, matrix, zones, day, minuteOfDay, useTraffic = true) {
  if (!useTraffic) {
    return {
      level: 0,
      label: 'Sin ajuste',
      color: TRAFFIC_LEVELS[0].color,
      mult: 1.0,
      matchedZones: []
    };
  }
  const base = getTrafficMultiplierAt(matrix, day, minuteOfDay);
  const zoneHit = getActiveZonePenalty(fromPt, toPt, zones, day, minuteOfDay);

  // Combine matrix multiplier with corridor bottleneck (avoid extreme double-counting)
  const extraFromZone = zoneHit.mult > 1 ? (zoneHit.mult - 1) * 0.72 : 0;
  const combined = Math.min(3.2, Number((base.mult + extraFromZone).toFixed(2)));
  const finalLevel = levelFromMultiplier(combined);
  return {
    level: finalLevel,
    label: TRAFFIC_LEVELS[finalLevel].label,
    color: TRAFFIC_LEVELS[finalLevel].color,
    mult: combined,
    matchedZones: zoneHit.matchedZones
  };
}

// Calibrate weekly matrix from real delivery logs
export function calibrateMatrixFromLogs(matrix, logs) {
  if (!Array.isArray(logs) || !logs.length) {
    return { updatedMatrix: matrix, updatedSlots: 0 };
  }
  const buckets = new Map();
  for (const log of logs) {
    if (typeof log.day !== 'number' || typeof log.hour !== 'number') continue;
    const ratio = Number(log.observedMult);
    if (!isFinite(ratio) || ratio < 0.7 || ratio > 3.5) continue;
    const key = `${log.day}-${log.hour}`;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(ratio);
  }

  const next = structuredClone(matrix);
  let updatedSlots = 0;
  for (const [key, values] of buckets.entries()) {
    const [dStr, hStr] = key.split('-');
    const d = Number(dStr);
    const h = Number(hStr);
    const avg = values.reduce((a, b) => a + b, 0) / values.length;
    const newLevel = levelFromMultiplier(avg);
    if (next[d] && next[d][h] !== newLevel) {
      next[d][h] = newLevel;
      updatedSlots++;
    }
  }
  return { updatedMatrix: next, updatedSlots };
}
