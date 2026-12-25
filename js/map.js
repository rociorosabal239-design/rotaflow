// Interactive Leaflet Map Controller for RotaFlow

import { isZoneActiveAt } from './traffic.js';

export class RotaMap {
  constructor(containerId, { onMapClick } = {}) {
    this.containerId = containerId;
    this.onMapClick = onMapClick;
    this.map = null;
    this.tileLayer = null;
    this.layers = {
      orders: null,
      depots: null,
      route: null,
      zones: null
    };
    this.showZones = true;
    this.pickMode = null; // null | 'start' | 'end' | 'zone'
    this.lastBoundsPoints = [];
  }

  init(theme = 'light') {
    if (!window.L) {
      console.warn('Leaflet not loaded');
      return false;
    }
    this.map = window.L.map(this.containerId, {
      zoomControl: true,
      preferCanvas: true
    }).setView([-23.5614, -46.6559], 12);

    this.setTheme(theme);

    this.layers.zones = window.L.layerGroup().addTo(this.map);
    this.layers.route = window.L.layerGroup().addTo(this.map);
    this.layers.orders = window.L.layerGroup().addTo(this.map);
    this.layers.depots = window.L.layerGroup().addTo(this.map);

    this.map.on('click', (e) => {
      if (this.pickMode && this.onMapClick) {
        this.onMapClick(this.pickMode, e.latlng);
      }
    });
    return true;
  }

  setTheme(theme) {
    if (!this.map) return;
    if (this.tileLayer) {
      this.map.removeLayer(this.tileLayer);
    }
    const url = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
    this.tileLayer = window.L.tileLayer(url, {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
      maxZoom: 19
    }).addTo(this.map);
  }

  setPickMode(mode) {
    this.pickMode = mode;
    const el = this.map?.getContainer();
    if (el) {
      el.style.cursor = mode ? 'crosshair' : '';
    }
  }

  toggleZones(show) {
    this.showZones = show;
    if (!this.map || !this.layers.zones) return;
    if (show) {
      this.layers.zones.addTo(this.map);
    } else {
      this.map.removeLayer(this.layers.zones);
    }
  }

  invalidate() {
    if (this.map) {
      setTimeout(() => this.map.invalidateSize(), 120);
    }
  }

  focusPoint(lat, lng, zoom = 15) {
    if (!this.map) return;
    this.map.flyTo([lat, lng], zoom, { duration: 0.5 });
  }

  fitAll() {
    if (!this.map || !this.lastBoundsPoints.length) return;
    if (this.lastBoundsPoints.length === 1) {
      this.map.setView(this.lastBoundsPoints[0], 14);
      return;
    }
    const bounds = window.L.latLngBounds(this.lastBoundsPoints);
    this.map.fitBounds(bounds, { padding: [52, 52], maxZoom: 15 });
  }

  render({ orders, startPoint, endPoint, routeMode, routeResult, zones, schedule }, autoFit = false) {
    if (!this.map) return;
    this.layers.orders.clearLayers();
    this.layers.depots.clearLayers();
    this.layers.route.clearLayers();
    this.layers.zones.clearLayers();

    const pts = [];

    // 1. Traffic peak zones
    if (Array.isArray(zones)) {
      const [hh, mm] = String(schedule?.time || '12:00').split(':').map(Number);
      const minuteOfDay = (hh || 12) * 60 + (mm || 0);
      for (const z of zones) {
        if (typeof z.lat !== 'number' || typeof z.lng !== 'number') continue;
        const activeNow = isZoneActiveAt(z, schedule?.day ?? 1, minuteOfDay);
        const color = activeNow ? '#dc2626' : '#f59e0b';
        window.L.circle([z.lat, z.lng], {
          radius: (Number(z.radiusKm) || 1.5) * 1000,
          color,
          weight: activeNow ? 2 : 1.2,
          dashArray: activeNow ? null : '5 5',
          fillColor: color,
          fillOpacity: activeNow ? 0.16 : 0.06
        })
          .bindPopup(
            `<strong>${escapeHtml(z.name)}</strong><br/>Horario: ${z.startHour}–${z.endHour}<br/>Estado actual: <b>${activeNow ? 'ACTIVA (tráfico denso)' : 'Inactiva a esta hora'}</b> · Factor ${z.mult}×`
          )
          .addTo(this.layers.zones);
      }
    }

    // 2. Route polylines colored by traffic level
    const seqMap = new Map();
    if (routeResult?.legs?.length) {
      routeResult.legs.forEach((leg, i) => {
        if (!leg.isReturn) {
          seqMap.set(leg.toId, i + 1);
        }
        const geom = leg.geometry || [
          [leg.from.lat, leg.from.lng],
          [leg.to.lat, leg.to.lng]
        ];
        // Outer white casing for crisp daytime visibility
        window.L.polyline(geom, {
          color: '#ffffff',
          weight: 8,
          opacity: 0.78,
          lineJoin: 'round',
          lineCap: 'round'
        }).addTo(this.layers.route);

        window.L.polyline(geom, {
          color: leg.color || '#0f766e',
          weight: 5,
          opacity: 0.94,
          dashArray: leg.isReturn ? '8 7' : null,
          lineJoin: 'round',
          lineCap: 'round'
        })
          .bindPopup(
            `<strong>${leg.isReturn ? 'Retorno' : `Tramo ${i + 1}`}</strong><br/>${leg.distKm} km · ${leg.trafficMin} min (${leg.trafficLabel} ${leg.mult}×)<br/>Salida ${leg.departTime} → Llegada ${leg.arrivalTime}`
          )
          .addTo(this.layers.route);
      });
    }

    // 3. Order pins
    orders.forEach((order, idx) => {
      if (typeof order.lat !== 'number' || typeof order.lng !== 'number') return;
      pts.push([order.lat, order.lng]);
      const seqNum = seqMap.get(order.id) || idx + 1;
      const pinClass = order.delivered ? 'delivered' : 'order';
      const icon = window.L.divIcon({
        className: '',
        html: `<div class="rf-pin ${pinClass}">${seqNum}</div>`,
        iconSize: [28, 28],
        iconAnchor: [14, 14]
      });
      window.L.marker([order.lat, order.lng], { icon })
        .bindPopup(
          `<strong>#${seqNum} ${order.delivered ? '(Entregado)' : ''}</strong><br/>${escapeHtml(order.address)}${order.cep ? `<br/><span style="opacity:.7">CEP ${order.cep}</span>` : ''}`
        )
        .addTo(this.layers.orders);
    });

    // 4. Start & End depot pins
    if (startPoint && typeof startPoint.lat === 'number') {
      pts.push([startPoint.lat, startPoint.lng]);
      const icon = window.L.divIcon({
        className: '',
        html: `<div class="rf-pin start">${routeMode === 'roundtrip' ? 'A/B' : 'A'}</div>`,
        iconSize: [32, 32],
        iconAnchor: [16, 16]
      });
      window.L.marker([startPoint.lat, startPoint.lng], { icon, zIndexOffset: 500 })
        .bindPopup(`<strong>${routeMode === 'roundtrip' ? 'Inicio y Retorno' : 'Punto de partida'}</strong><br/>${escapeHtml(startPoint.address)}`)
        .addTo(this.layers.depots);
    }

    if (routeMode === 'fixed_end' && endPoint && typeof endPoint.lat === 'number') {
      pts.push([endPoint.lat, endPoint.lng]);
      const icon = window.L.divIcon({
        className: '',
        html: `<div class="rf-pin end">B</div>`,
        iconSize: [32, 32],
        iconAnchor: [16, 16]
      });
      window.L.marker([endPoint.lat, endPoint.lng], { icon, zIndexOffset: 490 })
        .bindPopup(`<strong>Punto final fijo</strong><br/>${escapeHtml(endPoint.address)}`)
        .addTo(this.layers.depots);
    }

    this.lastBoundsPoints = pts;
    if (autoFit && pts.length) {
      this.fitAll();
    }
  }
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
