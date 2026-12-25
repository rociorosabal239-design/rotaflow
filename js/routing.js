// Geocoding (Nominatim + ViaCEP), OSRM Road Routing, Time-Dependent TSP Solver & External Nav Links

import { getGeoCache, setGeoCacheEntry } from './storage.js';
import { extractCep, lookupViaCep } from './ocr.js';
import {
  getCombinedTrafficFactor,
  timeToMinutes,
  minutesToTime,
  DAY_NAMES
} from './traffic.js';

const EARTH_RADIUS_KM = 6371;
const URBAN_TORTUOSITY = 1.32;

export function haversineKm(a, b) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h =
    sinLat * sinLat +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinLng * sinLng;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

function stripComplements(addr) {
  return String(addr || '')
    .replace(/\b(apto?|apartamento|bloco|bl\.?|sala|conj\.?|conjunto|andar|casa|fundos|lote|quadra|complemento|comp\.?)\s*[-:#]?\s*[a-z0-9]+/gi, '')
    .replace(/\bn[ºo°]\s*/gi, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/,\s*,+/g, ', ')
    .trim();
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

let lastNominatimCall = 0;

async function nominatimSearch(query) {
  const wait = Math.max(0, 950 - (Date.now() - lastNominatimCall));
  if (wait > 0) await sleep(wait);
  lastNominatimCall = Date.now();

  const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=br&addressdetails=1&q=${encodeURIComponent(query)}`;
  const resp = await fetch(url, {
    headers: { 'Accept-Language': 'pt-BR,es,en' }
  });
  if (!resp.ok) return null;
  const data = await resp.json();
  if (!Array.isArray(data) || !data.length) return null;
  const hit = data[0];
  return {
    lat: parseFloat(hit.lat),
    lng: parseFloat(hit.lon),
    displayName: hit.display_name,
    provider: 'Nominatim'
  };
}

export async function geocodeAddress(rawAddress, defaultCity = 'São Paulo, SP') {
  const clean = String(rawAddress || '').trim();
  if (!clean) return null;

  const cacheKey = `${clean.toLowerCase()}|${defaultCity.toLowerCase()}`;
  const cache = getGeoCache();
  if (cache[cacheKey]) return cache[cacheKey];

  let cepInfo = null;
  const cep = extractCep(clean);
  if (cep) {
    cepInfo = await lookupViaCep(cep);
  }

  // Try progressively broader queries for higher Brazil OCR success
  const candidates = [];
  if (cepInfo && cepInfo.street) {
    const numMatch = clean.match(/(?:,|\s)\s*(\d{1,5})\b/);
    const numPart = numMatch ? `, ${numMatch[1]}` : '';
    candidates.push(`${cepInfo.street}${numPart}, ${cepInfo.city}, ${cepInfo.state}, Brasil`);
  }
  candidates.push(stripComplements(clean));
  if (defaultCity && !clean.toLowerCase().includes(defaultCity.split(',')[0].trim().toLowerCase())) {
    candidates.push(`${stripComplements(clean)}, ${defaultCity}, Brasil`);
  }
  if (cepInfo && cepInfo.street) {
    candidates.push(`${cepInfo.street}, ${cepInfo.neighborhood}, ${cepInfo.city}, ${cepInfo.state}`);
  }
  if (cep) {
    candidates.push(`${cep}, Brasil`);
  }

  const seen = new Set();
  for (const q of candidates) {
    const key = q.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    try {
      const hit = await nominatimSearch(q);
      if (hit) {
        const result = {
          lat: hit.lat,
          lng: hit.lng,
          cep: cepInfo?.cep || cep || null,
          normalized: hit.displayName,
          provider: cepInfo ? 'ViaCEP + OSM' : 'OSM'
        };
        setGeoCacheEntry(cacheKey, result);
        return result;
      }
    } catch {
      // try next fallback
    }
  }
  return null;
}

export async function reverseGeocode(lat, lng) {
  try {
    const wait = Math.max(0, 700 - (Date.now() - lastNominatimCall));
    if (wait > 0) await sleep(wait);
    lastNominatimCall = Date.now();
    const url = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}&zoom=17&addressdetails=1`;
    const resp = await fetch(url, { headers: { 'Accept-Language': 'pt-BR,es,en' } });
    if (!resp.ok) return `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
    const data = await resp.json();
    const a = data.address || {};
    const street = [a.road, a.house_number].filter(Boolean).join(', ');
    const city = a.city || a.town || a.municipality || '';
    const suburb = a.suburb || a.neighbourhood || '';
    const pretty = [street, suburb, city].filter(Boolean).join(' - ');
    return pretty || data.display_name || `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
  } catch {
    return `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
  }
}

// Build NxN distance (km) and base duration (minutes) matrices using OSRM or Haversine fallback
export async function buildCostMatrix(nodes, avgSpeedKmh = 32) {
  const n = nodes.length;
  const distKm = Array.from({ length: n }, () => new Array(n).fill(0));
  const baseMin = Array.from({ length: n }, () => new Array(n).fill(0));

  // Try OSRM Table API first (fast real road distances)
  if (n >= 2 && n <= 45) {
    try {
      const coords = nodes.map((p) => `${p.lng},${p.lat}`).join(';');
      const url = `https://router.project-osrm.org/table/v1/driving/${coords}?annotations=distance,duration`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 7500);
      const resp = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);
      if (resp.ok) {
        const data = await resp.json();
        if (data.code === 'Ok' && Array.isArray(data.distances) && Array.isArray(data.durations)) {
          let valid = true;
          for (let i = 0; i < n; i++) {
            for (let j = 0; j < n; j++) {
              const d = data.distances[i]?.[j];
              const dur = data.durations[i]?.[j];
              if (d == null || dur == null) {
                valid = false;
                break;
              }
              distKm[i][j] = d / 1000;
              baseMin[i][j] = dur / 60;
            }
            if (!valid) break;
          }
          if (valid) {
            return { distKm, baseMin, source: 'OSRM real' };
          }
        }
      }
    } catch {
      // graceful fallback below
    }
  }

  // Fallback: urban Haversine estimation
  const speed = Math.max(12, Number(avgSpeedKmh) || 32);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const d = haversineKm(nodes[i], nodes[j]) * URBAN_TORTUOSITY;
      distKm[i][j] = d;
      baseMin[i][j] = (d / speed) * 60;
    }
  }
  return { distKm, baseMin, source: 'Estimación urbana' };
}

// Simulate an ordered stop sequence with time-dependent traffic memory
export function evaluateSequence({
  orderIndices, // indices into nodes[] for delivery stops
  startIdx,
  endIdx, // null for 'open', same as startIdx for 'roundtrip', fixed index for 'fixed_end'
  nodes,
  distKm,
  baseMin,
  trafficMatrix,
  zones,
  day,
  startTimeHHMM,
  serviceMinutes = 4,
  useTraffic = true
}) {
  const startClock = timeToMinutes(startTimeHHMM);
  let curClock = startClock;
  let totalDistKm = 0;
  let totalBaseMin = 0;
  let totalTrafficMin = 0;
  let totalServiceMin = 0;

  const fullPath = [startIdx, ...orderIndices];
  if (endIdx !== null && endIdx !== undefined) {
    fullPath.push(endIdx);
  }

  const legs = [];
  for (let k = 0; k < fullPath.length - 1; k++) {
    const fromIdx = fullPath[k];
    const toIdx = fullPath[k + 1];
    const fromNode = nodes[fromIdx];
    const toNode = nodes[toIdx];
    const dKm = distKm[fromIdx][toIdx];
    const bMin = baseMin[fromIdx][toIdx];

    const dayOffset = Math.floor(curClock / 1440);
    const curDay = (day + dayOffset) % 7;
    const minOfDay = ((Math.round(curClock) % 1440) + 1440) % 1440;

    const factor = getCombinedTrafficFactor(
      fromNode,
      toNode,
      trafficMatrix,
      zones,
      curDay,
      minOfDay,
      useTraffic
    );

    const legTrafficMin = bMin * factor.mult;
    const departTime = minutesToTime(curClock);
    curClock += legTrafficMin;
    const arrivalTime = minutesToTime(curClock);

    const isReturnToEnd = endIdx !== null && endIdx !== undefined && k === fullPath.length - 2;
    if (!isReturnToEnd) {
      curClock += serviceMinutes;
      totalServiceMin += serviceMinutes;
    }

    totalDistKm += dKm;
    totalBaseMin += bMin;
    totalTrafficMin += legTrafficMin;

    legs.push({
      fromIdx,
      toIdx,
      fromId: fromNode.id,
      toId: toNode.id,
      from: { lat: fromNode.lat, lng: fromNode.lng, label: fromNode.label, address: fromNode.address },
      to: { lat: toNode.lat, lng: toNode.lng, label: toNode.label, address: toNode.address },
      isReturn: isReturnToEnd,
      distKm: Number(dKm.toFixed(2)),
      baseMin: Number(bMin.toFixed(1)),
      trafficMin: Number(legTrafficMin.toFixed(1)),
      mult: factor.mult,
      level: factor.level,
      trafficLabel: factor.label,
      color: factor.color,
      matchedZones: factor.matchedZones,
      departTime,
      arrivalTime,
      geometry: null
    });
  }

  return {
    orderIndices,
    totalDistKm: Number(totalDistKm.toFixed(2)),
    totalBaseMin: Math.round(totalBaseMin),
    totalTrafficMin: Math.round(totalTrafficMin),
    totalServiceMin: Math.round(totalServiceMin),
    totalDurationMin: Math.round(totalTrafficMin + totalServiceMin),
    startTime: minutesToTime(startClock),
    finishTime: minutesToTime(curClock),
    legs
  };
}

// Nearest-neighbor + 2-opt optimization aware of routeMode ('roundtrip' | 'open' | 'fixed_end')
export function solveTspOrder({
  stopIndices,
  startIdx,
  endIdx,
  nodes,
  distKm,
  baseMin,
  trafficMatrix,
  zones,
  day,
  startTimeHHMM,
  serviceMinutes,
  useTraffic
}) {
  if (stopIndices.length <= 1) return [...stopIndices];

  const startClock = timeToMinutes(startTimeHHMM);
  const scoreEdge = (i, j, clockMin) => {
    if (!useTraffic) return baseMin[i][j];
    const d = (day + Math.floor(clockMin / 1440)) % 7;
    const mod = ((Math.round(clockMin) % 1440) + 1440) % 1440;
    const f = getCombinedTrafficFactor(nodes[i], nodes[j], trafficMatrix, zones, d, mod, true);
    return baseMin[i][j] * f.mult;
  };

  // Multi-start greedy nearest neighbor (try each stop as potential first stop when N <= 16)
  const firstCandidates = stopIndices.length <= 16 ? stopIndices : [null];
  let bestOrder = null;
  let bestScore = Infinity;

  for (const forcedFirst of firstCandidates) {
    const remaining = new Set(stopIndices);
    const route = [];
    let current = startIdx;
    let clock = startClock;

    if (forcedFirst !== null) {
      route.push(forcedFirst);
      remaining.delete(forcedFirst);
      clock += scoreEdge(current, forcedFirst, clock) + serviceMinutes;
      current = forcedFirst;
    }

    while (remaining.size > 0) {
      let pick = null;
      let pickCost = Infinity;
      for (const cand of remaining) {
        const c = scoreEdge(current, cand, clock);
        if (c < pickCost) {
          pickCost = c;
          pick = cand;
        }
      }
      route.push(pick);
      remaining.delete(pick);
      clock += pickCost + serviceMinutes;
      current = pick;
    }

    const ev = evaluateSequence({
      orderIndices: route,
      startIdx,
      endIdx,
      nodes,
      distKm,
      baseMin,
      trafficMatrix,
      zones,
      day,
      startTimeHHMM,
      serviceMinutes,
      useTraffic
    });
    const score = ev.totalTrafficMin + ev.totalDistKm * 0.15;
    if (score < bestScore) {
      bestScore = score;
      bestOrder = route;
    }
  }

  // 2-opt local improvement
  let improved = true;
  let iter = 0;
  const maxIter = 80;
  while (improved && iter < maxIter) {
    improved = false;
    iter++;
    for (let i = 0; i < bestOrder.length - 1; i++) {
      for (let k = i + 1; k < bestOrder.length; k++) {
        const candidate = [
          ...bestOrder.slice(0, i),
          ...bestOrder.slice(i, k + 1).reverse(),
          ...bestOrder.slice(k + 1)
        ];
        const ev = evaluateSequence({
          orderIndices: candidate,
          startIdx,
          endIdx,
          nodes,
          distKm,
          baseMin,
          trafficMatrix,
          zones,
          day,
          startTimeHHMM,
          serviceMinutes,
          useTraffic
        });
        const score = ev.totalTrafficMin + ev.totalDistKm * 0.15;
        if (score + 0.05 < bestScore) {
          bestScore = score;
          bestOrder = candidate;
          improved = true;
        }
      }
    }
  }

  return bestOrder;
}

// Fetch street-snapped geometry for the full route (best effort, chunked safely)
export async function fetchRouteGeometries(legs) {
  if (!legs || !legs.length) return legs;
  // Single multi-waypoint request for speed when <= 20 legs
  try {
    const waypoints = [legs[0].from, ...legs.map((l) => l.to)];
    if (waypoints.length <= 25) {
      const coords = waypoints.map((p) => `${p.lng},${p.lat}`).join(';');
      const url = `https://router.project-osrm.org/route/v1/driving/${coords}?overview=full&geometries=geojson&steps=false`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      const resp = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);
      if (resp.ok) {
        const data = await resp.json();
        const routeCoords = data?.routes?.[0]?.geometry?.coordinates;
        if (Array.isArray(routeCoords) && routeCoords.length >= 2) {
          // Slice full geometry by nearest vertex to each waypoint so every leg keeps its traffic color!
          const fullLatLng = routeCoords.map(([lng, lat]) => [lat, lng]);
          let searchStart = 0;
          const snapIndices = [0];
          for (let i = 1; i < waypoints.length - 1; i++) {
            const target = waypoints[i];
            let bestIdx = searchStart;
            let bestD = Infinity;
            for (let j = searchStart; j < fullLatLng.length; j++) {
              const d = (fullLatLng[j][0] - target.lat) ** 2 + (fullLatLng[j][1] - target.lng) ** 2;
              if (d < bestD) {
                bestD = d;
                bestIdx = j;
              }
            }
            snapIndices.push(bestIdx);
            searchStart = bestIdx;
          }
          snapIndices.push(fullLatLng.length - 1);

          return legs.map((leg, i) => {
            const s = snapIndices[i];
            const e = Math.max(s + 1, snapIndices[i + 1]);
            const slice = fullLatLng.slice(s, e + 1);
            return {
              ...leg,
              geometry: slice.length >= 2 ? slice : [[leg.from.lat, leg.from.lng], [leg.to.lat, leg.to.lng]]
            };
          });
        }
      }
    }
  } catch {
    // fallback straight lines
  }

  return legs.map((leg) => ({
    ...leg,
    geometry: [
      [leg.from.lat, leg.from.lng],
      [leg.to.lat, leg.to.lng]
    ]
  }));
}

// Predict total route time across hours 06..22 for Best Departure Window advisor
export function predictRouteByHour({
  day,
  matrix,
  zones,
  routeResult,
  nodes,
  distKm,
  baseMin,
  orderIndices,
  startIdx,
  endIdx,
  serviceMinutes
}) {
  const hours = [];
  for (let h = 6; h <= 22; h++) {
    const timeStr = `${String(h).padStart(2, '0')}:00`;
    if (routeResult && nodes && distKm && baseMin && orderIndices) {
      const ev = evaluateSequence({
        orderIndices,
        startIdx,
        endIdx,
        nodes,
        distKm,
        baseMin,
        trafficMatrix: matrix,
        zones,
        day,
        startTimeHHMM: timeStr,
        serviceMinutes,
        useTraffic: true
      });
      const avgMult = ev.totalBaseMin > 0 ? ev.totalTrafficMin / ev.totalBaseMin : 1;
      hours.push({ hour: h, durationMin: ev.totalTrafficMin, totalMin: ev.totalDurationMin, mult: Number(avgMult.toFixed(2)) });
    } else {
      // Generic hour profile from memorized weekly matrix when no route built yet
      const sample = getCombinedTrafficFactor(null, null, matrix, [], day, h * 60, true);
      hours.push({ hour: h, durationMin: Math.round(40 * sample.mult), totalMin: Math.round(40 * sample.mult), mult: sample.mult });
    }
  }
  return hours;
}

// Build Google Maps Directions URLs (auto-chunked to respect Google Maps waypoint limit)
export function buildGoogleMapsUrls(routeResult) {
  if (!routeResult?.legs?.length) return [];
  const points = [routeResult.legs[0].from, ...routeResult.legs.map((l) => l.to)];
  const maxStopsPerUrl = 10; // origin + 8 waypoints + destination
  const chunks = [];
  for (let i = 0; i < points.length - 1; i += maxStopsPerUrl - 1) {
    const slice = points.slice(i, i + maxStopsPerUrl);
    if (slice.length < 2) break;
    const origin = `${slice[0].lat},${slice[0].lng}`;
    const dest = `${slice[slice.length - 1].lat},${slice[slice.length - 1].lng}`;
    const mid = slice.slice(1, -1);
    const params = new URLSearchParams({
      api: '1',
      origin,
      destination: dest,
      travelmode: 'driving'
    });
    if (mid.length) {
      params.set('waypoints', mid.map((p) => `${p.lat},${p.lng}`).join('|'));
    }
    chunks.push({
      label: points.length <= maxStopsPerUrl ? 'Abrir ruta en Google Maps' : `Google Maps · Tramo ${chunks.length + 1}`,
      url: `https://www.google.com/maps/dir/?${params.toString()}`
    });
  }
  return chunks;
}

export function buildWazeUrl(pt) {
  return `https://waze.com/ul?ll=${pt.lat},${pt.lng}&navigate=yes`;
}

export function buildGoogleMapsStopUrl(pt) {
  return `https://www.google.com/maps/search/?api=1&query=${pt.lat},${pt.lng}`;
}

export function formatRouteShareText(routeResult, schedule, mode) {
  const modeLabel =
    mode === 'roundtrip'
      ? 'Volver al inicio'
      : mode === 'fixed_end'
        ? 'Punto final fijo'
        : 'Final en última entrega';
  const lines = [
    `RotaFlow — ${DAY_NAMES[schedule.day]} ${schedule.time} (${modeLabel})`,
    `Total: ${routeResult.totalDistKm} km | Tráfico est.: ${routeResult.totalTrafficMin} min | Fin aprox.: ${routeResult.finishTime}`,
    ''
  ];
  routeResult.legs.forEach((leg, idx) => {
    const tag = leg.isReturn ? 'FIN' : `${idx + 1}`;
    lines.push(`${tag}. ${leg.to.address} (${leg.arrivalTime} · ${leg.distKm} km · ${leg.trafficLabel})`);
  });
  const maps = buildGoogleMapsUrls(routeResult);
  if (maps.length) {
    lines.push('');
    maps.forEach((m) => lines.push(`${m.label}: ${m.url}`));
  }
  return lines.join('\n');
}
