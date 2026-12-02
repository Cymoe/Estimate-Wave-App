import React, { useEffect, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { outreachAPI, type OwnerConnections } from '../../lib/api';

type Node = OwnerConnections['nodes'][number];
type Placed = Node & { x: number; y: number; r: number; angle?: number };
/** The map's drawing area, in screen pixels: names keep one size whatever the screen, and use all the room there is. */
export type Area = { w: number; h: number };

const DEFAULT_AREA: Area = { w: 1000, h: 640 };
/** Room kept clear at the edges, so a name at the edge still shows. */
const EDGE = 30;

/**
 * The connections page for an owner. `name` titles it before the records are read; `from` is the Outreach page it
 * was opened from, so leaving goes back there with the owner's sheet open.
 */
export function connectionsPath(contactId: string, name: string, from: string): string {
  const q = new URLSearchParams();
  if (name) q.set('name', name);
  if (from.startsWith('/outreach')) q.set('from', from);
  const query = q.toString();
  return `/outreach/connections/${encodeURIComponent(contactId)}${query ? `?${query}` : ''}`;
}

const monthYear = (iso?: string) => (iso ? new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' }) : '');
const short = (name: string) => (name.length > 22 ? `${name.slice(0, 21)}…` : name);

/**
 * Where each name sits: the center in the middle, the names it dealt with evenly round the first ring, and each
 * second-ring name near the first-ring name it came through, spread over that name's slice of the outer ring.
 */
export function layout(nodes: Node[], area: Area = DEFAULT_AREA): Placed[] {
  const size = (n: Node) => (n.ring === 0 ? 16 : 6 + Math.min(n.deals, 10) * 0.9);
  const [cx, cy] = [area.w / 2, area.h / 2];
  // Rings stretched to the shape of the box: wide on a computer, tall on a phone.
  const ring1 = { x: area.w * 0.2, y: area.h * 0.24 };
  const ring2 = { x: area.w * 0.36, y: area.h * 0.4 };
  const out: Placed[] = [];
  const first = nodes.filter((n) => n.ring === 1);
  const angleOf = new Map<string, number>();
  const step = first.length ? (2 * Math.PI) / first.length : 0;
  for (const n of nodes.filter((x) => x.ring === 0)) out.push({ ...n, x: cx, y: cy, r: size(n) });
  first.forEach((n, i) => {
    const a = -Math.PI / 2 + i * step;
    angleOf.set(n.key, a);
    out.push({ ...n, x: cx + ring1.x * Math.cos(a), y: cy + ring1.y * Math.sin(a), r: size(n) });
  });
  const byParent = new Map<string, Node[]>();
  for (const n of nodes.filter((x) => x.ring === 2)) {
    const p = n.via ?? '';
    byParent.set(p, [...(byParent.get(p) ?? []), n]);
  }
  for (const [parent, kids] of byParent) {
    const base = angleOf.get(parent) ?? 0;
    const spread = Math.min(step || Math.PI, Math.PI / 2) * 0.8;
    kids.forEach((n, i) => {
      const a = kids.length === 1 ? base : base - spread / 2 + (spread * i) / (kids.length - 1);
      // Every other one a little further out, so neighbours' names don't sit on each other.
      const out2 = 1 + (i % 2) * 0.12;
      out.push({ ...n, x: cx + ring2.x * out2 * Math.cos(a), y: cy + ring2.y * out2 * Math.sin(a), r: size(n), angle: a });
    });
  }
  return out;
}

/**
 * The buyers and sellers around an owner, on a page of its own: the map fills the screen, the owner in the middle,
 * who they bought from and sold to round them, and the next names out. Each line is a sale, with an arrow to the
 * buyer. Tap a name to put it in the middle; Back returns. The same sales are listed beside the map (under it on a
 * phone) to read.
 */
export const ConnectionsView: React.FC<{ organizationId: string; contactId: string; name: string; onLeave: () => void }> = ({ organizationId, contactId, name, onLeave }) => {
  // The names put in the middle, in turn: undefined is the owner this opened from.
  const [trail, setTrail] = useState<Array<string | undefined>>([undefined]);
  const [map, setMap] = useState<OwnerConnections | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  // The owner's own name, as the records have it, for "Back to …".
  const [home, setHome] = useState(name);
  // Where each name is on the map, kept across re-centring so the names glide to their new places.
  const bodies = useRef(new Map<string, Body>());
  const current = trail[trail.length - 1];
  useEffect(() => {
    let stale = false;
    // The map on screen stays while the next one is read, so a tap re-centres it rather than blanking it.
    setLoading(true);
    setFailed(false);
    outreachAPI
      .connections(organizationId, contactId, current)
      .then((m) => {
        if (stale) return;
        setMap(m);
        const middle = m.nodes.find((p) => p.ring === 0)?.name;
        if (current === undefined && middle) setHome(middle);
      })
      .catch(() => !stale && setFailed(true))
      .finally(() => !stale && setLoading(false));
    return () => {
      stale = true;
    };
  }, [organizationId, contactId, current]);
  const names = new Map((map?.nodes ?? []).map((p) => [p.key, p.name]));
  const centerName = map?.nodes.find((p) => p.ring === 0)?.name ?? current ?? home;
  const open = (n: string) => setTrail((t) => [...t, n]);
  const drawn = map && map.links.length > 0;
  return (
    <div className="flex flex-col gap-3 p-3 md:p-5 text-sm min-h-[calc(100dvh-4rem)]" data-testid="connections">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <button type="button" onClick={onLeave} className="flex items-center gap-1 text-[#7fb0e0] hover:text-white min-h-[44px]" data-testid="connections-leave">
          <ChevronRight className="w-4 h-4 rotate-180" /> Outreach
        </button>
        {trail.length > 1 && (
          <button type="button" onClick={() => setTrail((t) => t.slice(0, -1))} className="flex items-center gap-1 text-[#7fb0e0] hover:text-white min-h-[44px]" data-testid="connections-back">
            <ChevronRight className="w-4 h-4 rotate-180" /> Back to {trail[trail.length - 2] ?? (home || 'the owner')}
          </button>
        )}
      </div>
      <div>
        <h1 className="text-lg md:text-xl font-semibold text-white break-words">{centerName ? `Connections · ${centerName}` : 'Connections'}</h1>
        {drawn && (
          <div className="flex flex-wrap gap-x-4 gap-y-1 pt-1 text-xs text-gray-400">
            <span>
              <span className="inline-block w-3 h-0.5 align-middle bg-[#7fb0e0] mr-1" /> a sale, arrow to the buyer
            </span>
            <span>Bigger circle: more deals</span>
            <span>Drag the names around · tap one to put it in the middle · pinch or scroll to zoom</span>
            {loading && <span className="text-[#7fb0e0]">Reading…</span>}
          </div>
        )}
      </div>
      {!map && !failed && loading && <p className="text-gray-500">Reading the county's deed records…</p>}
      {failed && <p className="text-gray-400">Couldn’t read the connections. Go back and try again.</p>}
      {map && !map.deals && <p className="text-gray-400">This county’s records don’t list past sales, so there’s nothing to map yet.</p>}
      {map && map.deals && map.links.length === 0 && <p className="text-gray-400">No sales on file for {centerName}.</p>}
      {drawn && (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px] items-start">
          <div className="rounded-xl border border-white/10 bg-[#161616] overflow-hidden h-[70dvh] min-h-[420px] lg:h-[calc(100dvh-12rem)] lg:min-h-[520px]">
            <ForceMap map={map} bodies={bodies.current} onOpen={open} centerName={centerName} />
          </div>
          <div className="lg:max-h-[calc(100dvh-12rem)] lg:overflow-y-auto">
            <div className="text-xs font-medium text-gray-400 uppercase tracking-wider pb-1">The sales</div>
            <ul className="divide-y divide-white/5 border-y border-white/5" data-testid="connections-list">
              {map.links.map((l, i) => (
                <li key={`${l.from}-${l.to}-${i}`} className="py-2 text-gray-300 break-words">
                  <NameButton name={names.get(l.from) ?? l.from} onOpen={open} center={l.from === map.center} /> sold {l.address} to{' '}
                  <NameButton name={names.get(l.to) ?? l.to} onOpen={open} center={l.to === map.center} />
                  {l.date ? <span className="text-gray-500">, {monthYear(l.date)}</span> : null}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
};

/** A name's place on the map and how fast it's moving; `fx`/`fy` hold it where a finger has it. */
type Body = { x: number; y: number; vx: number; vy: number; fx?: number; fy?: number };

/** How the map moves: names push each other apart, each sale pulls its two names together, and all drift to the middle. */
const REPULSE = 9000;
const SPRING = 0.035;
const GRAVITY = 0.0025;
const CENTER_PULL = 0.08;
const FRICTION = 0.82;
const COOL = 0.982;
const STOP = 0.004;

/** About how wide a name's label is drawn, in pixels. */
const labelWidth = (n: Node) => short(n.name).length * (n.ring === 0 ? 17 : n.ring === 1 ? 14 : 12) * 0.55;
const radius = (n: Node) => (n.ring === 0 ? 16 : 6 + Math.min(n.deals, 10) * 0.9);

/** One step of the physics: forces scaled by `alpha`, which cools so the map settles, and heats again when a name is dragged. */
export function stepForces(nodes: Node[], links: OwnerConnections['links'], bodies: Map<string, Body>, alpha: number, area: Area = DEFAULT_AREA) {
  const [cx, cy] = [area.w / 2, area.h / 2];
  // Lines as long as the room allows: a big screen spreads the web out, a phone keeps it close.
  const nearLength = Math.min(220, Math.max(110, Math.min(area.w, area.h) * 0.26));
  const farLength = nearLength * 0.75;
  // Pulled in less across a wide screen, so the web spreads sideways into the room.
  const wide = Math.min(1, area.h / area.w);
  const tall = Math.min(1, area.w / area.h);
  // More room, more push, so a big screen is filled rather than a small knot in the middle of it.
  const push = REPULSE * Math.min(2.2, Math.max(0.7, (Math.min(area.w, area.h) / 600) ** 2));
  const list = nodes.map((n) => [n, bodies.get(n.key)!] as const).filter(([, b]) => b);
  const ax = new Map<string, number>();
  const ay = new Map<string, number>();
  const add = (k: string, x: number, y: number) => {
    ax.set(k, (ax.get(k) ?? 0) + x);
    ay.set(k, (ay.get(k) ?? 0) + y);
  };
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const [na, a] = list[i];
      const [nb, b] = list[j];
      let dx = a.x - b.x;
      let dy = a.y - b.y;
      if (dx === 0 && dy === 0) {
        dx = (i - j) * 0.5;
        dy = 0.5;
      }
      // Names are wider than tall, so side by side they push harder: the web spreads sideways and the names don't overlap.
      const d2 = Math.max((dx * dx) / 3 + dy * dy, 120);
      const d = Math.sqrt(d2);
      const f = push / d2;
      add(na.key, (dx / d) * f, (dy / d) * f);
      add(nb.key, (-dx / d) * f, (-dy / d) * f);
    }
  }
  const ring = new Map(nodes.map((n) => [n.key, n.ring]));
  for (const l of links) {
    const [a, b] = [bodies.get(l.from), bodies.get(l.to)];
    if (!a || !b || l.from === l.to) continue;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const d = Math.hypot(dx, dy) || 1;
    const rest = ring.get(l.from) === 0 || ring.get(l.to) === 0 ? nearLength : farLength;
    const f = SPRING * (d - rest);
    add(l.from, (dx / d) * f, (dy / d) * f);
    add(l.to, (-dx / d) * f, (-dy / d) * f);
  }
  for (const [n, b] of list) {
    add(n.key, (cx - b.x) * GRAVITY * wide, (cy - b.y) * GRAVITY * tall);
    if (b.fx !== undefined && b.fy !== undefined) {
      b.x = b.fx;
      b.y = b.fy;
      b.vx = 0;
      b.vy = 0;
      continue;
    }
    // The name in the middle glides back to the middle (after a drag, or when a tap puts a new name there).
    if (n.ring === 0) {
      b.x += (cx - b.x) * CENTER_PULL;
      b.y += (cy - b.y) * CENTER_PULL;
      b.vx = 0;
      b.vy = 0;
      continue;
    }
    b.vx = (b.vx + (ax.get(n.key) ?? 0) * alpha) * FRICTION;
    b.vy = (b.vy + (ay.get(n.key) ?? 0) * alpha) * FRICTION;
    // Kept far enough in that the whole name shows, not just the circle.
    const side = Math.min(area.w / 2, EDGE + labelWidth(n) / 2);
    b.x = Math.min(area.w - side, Math.max(side, b.x + b.vx));
    b.y = Math.min(area.h - EDGE - 14, Math.max(EDGE, b.y + b.vy));
  }
}

/** The smallest room the web is laid out in: on a phone it's drawn bigger than the screen and fitted, and a pinch reads it. */
const MIN_ROOM: Area = { w: 520, h: 560 };
const ZOOM_MIN = 0.3;
const ZOOM_MAX = 4;
/** The room the names move in, for a box this size. */
const roomFor = (box: Area): Area => ({ w: Math.max(box.w, MIN_ROOM.w), h: Math.max(box.h, MIN_ROOM.h) });
/** How the room is shown in the box: zoomed by `k`, moved by `x`/`y`. Fitted is the whole room in view. */
type View = { k: number; x: number; y: number };
const fitted = (box: Area, room: Area): View => {
  const k = Math.min(box.w / room.w, box.h / room.h, 1);
  return { k, x: (box.w - room.w * k) / 2, y: (box.h - room.h * k) / 2 };
};

/**
 * The map, alive: names float into place, push apart and spring back like a web; a name can be dragged and the
 * rest follow; tapping one puts it in the middle and the map re-centres round it. Names already on the map keep
 * their places when it changes, so it moves rather than redraws. Like Obsidian's graph, it zooms (pinch, or the
 * mouse wheel) and pans (drag the empty space); Fit brings it all back into view.
 */
const ForceMap: React.FC<{ map: OwnerConnections; bodies: Map<string, Body>; onOpen: (name: string) => void; centerName: string }> = ({ map, bodies, onOpen, centerName }) => {
  const svg = useRef<SVGSVGElement>(null);
  const [, setFrame] = useState(0);
  const [box, setBox] = useState<Area>(DEFAULT_AREA);
  const room = roomFor(box);
  const roomRef = useRef(room);
  roomRef.current = room;
  const [view, setViewState] = useState<View>(() => fitted(DEFAULT_AREA, roomFor(DEFAULT_AREA)));
  const viewRef = useRef(view);
  const setView = (v: View) => {
    viewRef.current = v;
    setViewState(v);
  };
  // Has the person zoomed or panned? Until they do, the view follows the box.
  const moved = useRef(false);
  const alpha = useRef(1);
  const raf = useRef<number | null>(null);
  const press = useRef<{ key: string; x: number; y: number; moved: boolean } | null>(null);
  // Fingers (or the mouse) on the empty space: one pans, two pinch.
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ view: View; mid: { x: number; y: number }; spread: number } | null>(null);
  const dragged = useRef(false);
  const [active, setActive] = useState<string | null>(null);
  const still = typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  // New names start where they're joined to the map (or on their ring), so they grow out of it.
  const seed = layout(map.nodes, room);
  for (const p of seed) {
    if (bodies.has(p.key)) continue;
    const partner = map.links.map((l) => (l.from === p.key ? l.to : l.to === p.key ? l.from : null)).find((k) => k && bodies.has(k));
    const from = partner ? bodies.get(partner)! : undefined;
    bodies.set(p.key, from ? { x: from.x + (Math.random() - 0.5) * 30, y: from.y + (Math.random() - 0.5) * 30, vx: 0, vy: 0 } : { x: p.x, y: p.y, vx: 0, vy: 0 });
  }

  const run = () => {
    if (still) {
      for (let i = 0; i < 300; i++) stepForces(map.nodes, map.links, bodies, 1, roomRef.current);
      setFrame((f) => f + 1);
      return;
    }
    if (raf.current !== null) return;
    const tick = () => {
      stepForces(map.nodes, map.links, bodies, alpha.current, roomRef.current);
      alpha.current *= COOL;
      setFrame((f) => f + 1);
      raf.current = alpha.current > STOP || press.current ? window.requestAnimationFrame(tick) : null;
    };
    raf.current = window.requestAnimationFrame(tick);
  };
  const heat = (to: number) => {
    alpha.current = Math.max(alpha.current, to);
    run();
  };

  useEffect(() => {
    heat(1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map]);
  useEffect(
    () => () => {
      if (raf.current !== null) window.cancelAnimationFrame(raf.current);
    },
    [],
  );
  // The map is as big as its box: when the box changes size (a turned phone, a wider window), the names spread into it.
  useEffect(() => {
    const el = svg.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let was = { w: DEFAULT_AREA.w, h: DEFAULT_AREA.h };
    const seen = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width < 50 || height < 50) return;
      if (Math.abs(was.w - width) < 1 && Math.abs(was.h - height) < 1) return;
      const [before, after] = [roomFor(was), roomFor({ w: width, h: height })];
      // Names move with the room's middle, then settle into the new room.
      for (const b of bodies.values()) {
        b.x += (after.w - before.w) / 2;
        b.y += (after.h - before.h) / 2;
      }
      was = { w: width, h: height };
      roomRef.current = after;
      setBox(was);
      if (!moved.current) setView(fitted(was, after));
      heat(0.5);
    });
    seen.observe(el);
    return () => seen.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Where a point on the screen is in the box (before zoom), and in the room (after). */
  const toBox = (clientX: number, clientY: number) => {
    const el = svg.current;
    const m = el?.getScreenCTM?.();
    if (!el || !m || !el.createSVGPoint) return null;
    const pt = el.createSVGPoint();
    pt.x = clientX;
    pt.y = clientY;
    const p = pt.matrixTransform(m.inverse());
    return { x: p.x, y: p.y };
  };
  const toRoom = (clientX: number, clientY: number) => {
    const p = toBox(clientX, clientY);
    const v = viewRef.current;
    return p ? { x: (p.x - v.x) / v.k, y: (p.y - v.y) / v.k } : null;
  };
  /** Zoom by `by`, keeping the point `at` (in the box) where it is. */
  const zoomAt = (from: View, by: number, at: { x: number; y: number }): View => {
    const k = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, from.k * by));
    const f = k / from.k;
    return { k, x: at.x - (at.x - from.x) * f, y: at.y - (at.y - from.y) * f };
  };

  // The mouse wheel (or a trackpad pinch) zooms where the pointer is. Added by hand: React's wheel listener can't stop the page scrolling.
  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      const at = toBox(e.clientX, e.clientY);
      if (!at) return;
      e.preventDefault();
      moved.current = true;
      setView(zoomAt(viewRef.current, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), at));
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, []);

  const startGesture = () => {
    const pts = [...pointers.current.values()];
    if (!pts.length) {
      gesture.current = null;
      return;
    }
    const mid = { x: pts.reduce((t, p) => t + p.x, 0) / pts.length, y: pts.reduce((t, p) => t + p.y, 0) / pts.length };
    const spread = pts.length > 1 ? Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) : 0;
    gesture.current = { view: viewRef.current, mid, spread };
  };
  const backgroundDown = (e: React.PointerEvent) => {
    const at = toBox(e.clientX, e.clientY);
    if (!at) return;
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, at);
    startGesture();
  };
  const backgroundMove = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return false;
    const at = toBox(e.clientX, e.clientY);
    const g = gesture.current;
    if (!at || !g) return true;
    pointers.current.set(e.pointerId, at);
    const pts = [...pointers.current.values()];
    const mid = { x: pts.reduce((t, p) => t + p.x, 0) / pts.length, y: pts.reduce((t, p) => t + p.y, 0) / pts.length };
    let next: View = { ...g.view, x: g.view.x + mid.x - g.mid.x, y: g.view.y + mid.y - g.mid.y };
    if (pts.length > 1 && g.spread > 0) next = zoomAt(next, Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) / g.spread, mid);
    moved.current = true;
    setView(next);
    return true;
  };
  const backgroundUp = (e: React.PointerEvent) => {
    if (!pointers.current.delete(e.pointerId)) return false;
    startGesture();
    return true;
  };

  const down = (e: React.PointerEvent, key: string) => {
    const b = bodies.get(key);
    if (!b) return;
    // A name pressed is a name dragged, not the map panned.
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    press.current = { key, x: e.clientX, y: e.clientY, moved: false };
    dragged.current = false;
    b.fx = b.x;
    b.fy = b.y;
    setActive(key);
    heat(0.3);
  };
  const move = (e: React.PointerEvent) => {
    if (backgroundMove(e)) return;
    const p = press.current;
    if (!p) return;
    if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > 6) p.moved = true;
    const at = toRoom(e.clientX, e.clientY);
    const b = bodies.get(p.key);
    if (at && b && p.moved) {
      b.fx = at.x;
      b.fy = at.y;
    }
    heat(0.3);
  };
  const up = (e: React.PointerEvent) => {
    if (backgroundUp(e)) return;
    const p = press.current;
    if (!p) return;
    const b = bodies.get(p.key);
    if (b) {
      b.fx = undefined;
      b.fy = undefined;
    }
    dragged.current = p.moved;
    press.current = null;
    setActive(null);
    heat(0.2);
  };
  const fit = () => {
    moved.current = false;
    setView(fitted(box, room));
  };

  const ring = new Map(map.nodes.map((n) => [n.key, n]));
  const touching = (k: string) => !active || k === active || map.links.some((l) => (l.from === active && l.to === k) || (l.to === active && l.from === k));
  const isFitted = (() => {
    const f = fitted(box, room);
    return Math.abs(f.k - view.k) < 0.01 && Math.abs(f.x - view.x) < 2 && Math.abs(f.y - view.y) < 2;
  })();
  return (
    <div className="relative w-full h-full">
      <svg
        ref={svg}
        viewBox={`0 0 ${box.w} ${box.h}`}
        className="w-full h-full block select-none cursor-grab active:cursor-grabbing"
        style={{ touchAction: 'none' }}
        role="img"
        aria-label={`Sales around ${centerName}`}
        data-testid="connections-map"
        onPointerDown={backgroundDown}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
      >
        <defs>
          <marker id="arrow-near" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" fill="#7fb0e0" />
          </marker>
          <marker id="arrow-far" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" fill="#6b7280" />
          </marker>
        </defs>
        {/* The empty space, so a press anywhere off a name pans. */}
        <rect x={0} y={0} width={box.w} height={box.h} fill="transparent" />
        <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`} data-testid="connections-view">
          {map.links.map((l, i) => {
            const [a, b] = [bodies.get(l.from), bodies.get(l.to)];
            const [na, nb] = [ring.get(l.from), ring.get(l.to)];
            if (!a || !b || !na || !nb) return null;
            // Stop the line at the edge of each circle, so the arrow shows.
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const len = Math.hypot(dx, dy) || 1;
            const near = na.ring === 0 || nb.ring === 0;
            const lit = !active || l.from === active || l.to === active;
            return (
              <line
                key={`${l.from}-${l.to}-${i}`}
                x1={a.x + (dx / len) * radius(na)}
                y1={a.y + (dy / len) * radius(na)}
                x2={b.x - (dx / len) * (radius(nb) + 2)}
                y2={b.y - (dy / len) * (radius(nb) + 2)}
                stroke={near || (active && lit) ? '#7fb0e0' : '#6b7280'}
                strokeWidth={near ? 1.8 : 1.2}
                strokeOpacity={lit ? (near ? 0.9 : 0.7) : 0.12}
                markerEnd={`url(#arrow-${near || (active && lit) ? 'near' : 'far'})`}
              />
            );
          })}
          {map.nodes.map((n) => {
            const b = bodies.get(n.key);
            if (!b) return null;
            const r = radius(n);
            const lit = touching(n.key);
            return (
              <g
                key={n.key}
                role="button"
                tabIndex={0}
                onPointerDown={(e) => down(e, n.key)}
                onClick={() => {
                  // A drag that ends on the name isn't a tap.
                  if (dragged.current) {
                    dragged.current = false;
                    return;
                  }
                  if (n.ring !== 0) onOpen(n.name);
                }}
                onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && n.ring !== 0 && onOpen(n.name)}
                className={n.ring === 0 ? 'cursor-grab' : 'cursor-pointer'}
                style={{ touchAction: 'none', outline: 'none', opacity: lit ? 1 : 0.25, transition: 'opacity 150ms' }}
                data-testid="connections-node"
                data-ring={n.ring}
              >
                <title>{`${n.name} · ${n.deals} ${n.deals === 1 ? 'deal' : 'deals'}`}</title>
                {/* A bigger, unseen circle round each name: easier to catch with a finger. */}
                <circle cx={b.x} cy={b.y} r={Math.max(r, 20)} fill="transparent" />
                <circle cx={b.x} cy={b.y} r={r} fill={n.ring === 0 ? '#336699' : n.ring === 1 ? '#1E3A55' : '#262626'} stroke={n.ring === 2 ? '#4b5563' : '#7fb0e0'} strokeWidth={n.key === active ? 3 : n.ring === 0 ? 2 : 1.2} />
                <text x={b.x} y={b.y + r + 16} textAnchor="middle" fontSize={n.ring === 0 ? 17 : n.ring === 1 ? 14 : 12} fontWeight={n.ring === 0 ? 600 : 400} fill={n.ring === 2 ? '#9ca3af' : '#e5e7eb'} style={{ paintOrder: 'stroke', stroke: '#121212', strokeWidth: 3, pointerEvents: 'none' }}>
                  {short(n.name)}
                </text>
              </g>
            );
          })}
        </g>
      </svg>
      <div className="absolute right-2 top-2 flex gap-1">
        {[
          ['−', 'Zoom out', 1 / 1.4],
          ['+', 'Zoom in', 1.4],
        ].map(([label, title, by]) => (
          <button
            key={label as string}
            type="button"
            aria-label={title as string}
            onClick={() => {
              moved.current = true;
              setView(zoomAt(viewRef.current, by as number, { x: box.w / 2, y: box.h / 2 }));
            }}
            className="w-9 h-9 rounded-lg bg-[#222222]/90 border border-white/10 text-gray-200 hover:text-white text-lg leading-none"
          >
            {label}
          </button>
        ))}
        {!isFitted && (
          <button type="button" onClick={fit} className="h-9 px-3 rounded-lg bg-[#222222]/90 border border-white/10 text-gray-200 hover:text-white text-xs" data-testid="connections-fit">
            Fit
          </button>
        )}
      </div>
    </div>
  );
};

const NameButton: React.FC<{ name: string; onOpen: (name: string) => void; center: boolean }> = ({ name, onOpen, center }) =>
  center ? (
    <span className="text-white font-medium">{name}</span>
  ) : (
    <button type="button" onClick={() => onOpen(name)} className="text-[#7fb0e0] underline underline-offset-2 hover:text-white">
      {name}
    </button>
  );
