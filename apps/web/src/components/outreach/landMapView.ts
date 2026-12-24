import * as L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { LandMapData } from './LandMap';

type Measure = 'start' | 'end' | number | null;
export type MapNotice = 'loading' | 'failed' | 'ready';
type Callbacks = {
  imagery: (status: MapNotice) => void;
  flood: (status: MapNotice | null) => void;
  measure: (value: Measure) => void;
};

const imagery = 'https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPPlus/ImageServer/exportImage';
const fema = 'https://hazards.fema.gov/arcgis/rest/services/public/NFHL/MapServer/export';
const latLng = ([lon, lat]: [number, number]): L.LatLngTuple => [lat, lon];
const feet = (meters: number) => Math.round(meters / 0.3048);

// Request just the visible rectangle from the public services. Use Web Mercator for
// both images so they line up with the projected parcel even after panning.
function raster(view: L.Map, hazard: boolean) {
  const bounds = view.getBounds();
  const { x: left, y: bottom } = L.CRS.EPSG3857.project(bounds.getSouthWest());
  const { x: right, y: top } = L.CRS.EPSG3857.project(bounds.getNorthEast());
  const { x, y } = view.getSize();
  const scale = Math.min(window.devicePixelRatio || 1, 2, 1600 / Math.max(x, y));
  const query = new URLSearchParams({
    f: 'image', bbox: [left, bottom, right, top].join(','), bboxSR: '3857', imageSR: '3857',
    size: [Math.round(x * scale), Math.round(y * scale)].join(','),
    ...(hazard ? { layers: 'show:28', format: 'png32', transparent: 'true' } : { format: 'jpg' }),
  });
  return L.imageOverlay(`${hazard ? fema : imagery}?${query}`, bounds, {
    pane: 'tilePane', zIndex: hazard ? 3 : 2, opacity: hazard ? 0.65 : 1,
    attribution: hazard ? 'FEMA' : 'USGS / USDA',
  });
}

/** Mounted only while a particular parcel is open. The aerial is independent of the screening results. */
export function mountLandMap(element: HTMLElement, data: LandMapData, notify: Callbacks) {
  const view = L.map(element, { attributionControl: false, scrollWheelZoom: false, minZoom: 9, maxZoom: 21 });
  const boundary = L.polygon(data.rings.map((ring) => ring.map(latLng)), {
    color: '#22e6ff', weight: 3, fillOpacity: 0.08, interactive: false,
  }).addTo(view);
  const fit = () => view.fitBounds(boundary.getBounds(), { padding: [32, 32], maxZoom: 19, animate: false });
  fit();
  L.control.attribution({ prefix: false }).addTo(view);
  L.control.scale({ metric: false, maxWidth: 90 }).addTo(view);
  for (const line of data.roads ?? []) {
    L.polyline(line.map(latLng), { weight: 4, color: '#111827', opacity: 0.6, interactive: false }).addTo(view);
    L.polyline(line.map(latLng), { weight: 2, color: '#fff', dashArray: '6 5', interactive: false }).addTo(view);
  }
  for (const line of data.pipelines ?? []) {
    L.polyline(line.map(latLng), { weight: 4, color: '#ff9e32', interactive: false }).addTo(view);
  }
  for (const point of data.wells ?? []) {
    L.circleMarker(latLng(point), { radius: 5, color: '#fff', weight: 2, fillColor: '#e52182', fillOpacity: 1, interactive: false }).addTo(view);
  }

  let aerial: L.ImageOverlay | undefined;
  let flood: L.ImageOverlay | undefined;
  // Show cached imagery immediately. A separate, slower NAIP request sharpens close views.
  let sharp = false;
  const base = L.tileLayer('https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}', {
    maxNativeZoom: 16, maxZoom: 21, zIndex: 1, attribution: 'USGS / USDA',
  }).on('tileload', () => notify.imagery('ready')).on('tileerror', () => {
    if (!sharp) notify.imagery('failed');
  }).addTo(view);
  let showFlood = false;
  const refreshFlood = () => {
    flood?.off('load error').remove();
    if (!showFlood) return notify.flood(null);
    notify.flood('loading');
    flood = raster(view, true)
      .on('load', () => notify.flood('ready'))
      .on('error', () => { flood?.remove(); notify.flood('failed'); })
      .addTo(view);
  };
  const refresh = () => {
    const size = view.getSize();
    if (!size.x || !size.y) return;
    refreshFlood();
    aerial?.off('load error').remove();
    sharp = false;
    if (view.getZoom() < 16) return;
    aerial = raster(view, false).on('load', () => {
      sharp = true;
      notify.imagery('ready');
    }).on('error', () => aerial?.remove()).addTo(view);
  };
  view.on('moveend', refresh);
  refresh();
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
    const hidden = !view.getSize().x || !view.getSize().y;
    view.invalidateSize({ debounceMoveend: true });
    if (hidden && element.clientWidth && element.clientHeight) fit();
  });
  observer?.observe(element);

  const marks = L.layerGroup().addTo(view);
  const pen = { color: '#fff', fillColor: '#2563eb', fillOpacity: 1, weight: 2, radius: 5, interactive: false };
  let start: L.LatLng | undefined;
  let measuring = false;
  view.on('click', ({ latlng }: L.LeafletMouseEvent) => {
    if (!measuring) return;
    L.circleMarker(latlng, pen).addTo(marks);
    if (!start) {
      start = latlng;
      notify.measure('end');
    } else {
      L.polyline([start, latlng], { color: '#ffeb30', weight: 3, interactive: false }).addTo(marks);
      notify.measure(feet(start.distanceTo(latlng)));
      measuring = false;
      element.style.cursor = '';
      view.doubleClickZoom.enable();
    }
  });

  return {
    fit,
    toggleFlood() {
      showFlood = !showFlood;
      refreshFlood();
    },
    measure(enable: boolean) {
      marks.clearLayers();
      start = undefined;
      measuring = enable;
      element.style.cursor = enable ? 'crosshair' : '';
      if (enable) view.doubleClickZoom.disable();
      else view.doubleClickZoom.enable();
      notify.measure(enable ? 'start' : null);
    },
    remove() {
      observer?.disconnect();
      aerial?.off('load error');
      base.off('tileload tileerror');
      flood?.off('load error');
      view.remove();
    },
  };
}
