import React, { useEffect, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { SlideOutDrawer } from '../common/SlideOutDrawer';
import { outreachAPI, type OwnerConnections } from '../../lib/api';

type Node = OwnerConnections['nodes'][number];
type Placed = Node & { x: number; y: number; r: number; angle?: number };

const SIZE = 600;
const MID = SIZE / 2;
const RING1 = 160;
const RING2 = 238;
/** Room round the drawing for the outer names. */
const PAD = 90;

const monthYear = (iso?: string) => (iso ? new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' }) : '');
const short = (name: string) => (name.length > 22 ? `${name.slice(0, 21)}…` : name);

/**
 * Where each name sits: the center in the middle, the names it dealt with evenly round the first ring, and each
 * second-ring name near the first-ring name it came through, spread over that name's slice of the outer ring.
 */
export function layout(nodes: Node[]): Placed[] {
  const size = (n: Node) => (n.ring === 0 ? 16 : 6 + Math.min(n.deals, 10) * 0.9);
  const out: Placed[] = [];
  const first = nodes.filter((n) => n.ring === 1);
  const angleOf = new Map<string, number>();
  const step = first.length ? (2 * Math.PI) / first.length : 0;
  for (const n of nodes.filter((x) => x.ring === 0)) out.push({ ...n, x: MID, y: MID, r: size(n) });
  first.forEach((n, i) => {
    const a = -Math.PI / 2 + i * step;
    angleOf.set(n.key, a);
    out.push({ ...n, x: MID + RING1 * Math.cos(a), y: MID + RING1 * Math.sin(a), r: size(n) });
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
      const radius = RING2 + (i % 2) * 40;
      out.push({ ...n, x: MID + radius * Math.cos(a), y: MID + radius * Math.sin(a), r: size(n), angle: a });
    });
  }
  return out;
}

/**
 * The buyers and sellers around an owner, drawn: the owner in the middle, who they bought from and sold to round
 * them, and the next names out. Each line is a sale, with an arrow to the buyer. Tap a name to put it in the middle;
 * Back returns. The same sales are listed under the map to read.
 */
export const ConnectionsSheet: React.FC<{ organizationId: string; contactId: string; name: string; onClose: () => void }> = ({ organizationId, contactId, name, onClose }) => {
  // The names put in the middle, in turn: undefined is the owner whose sheet this opened from.
  const [trail, setTrail] = useState<Array<string | undefined>>([undefined]);
  const [map, setMap] = useState<OwnerConnections | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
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
      .then((m) => !stale && setMap(m))
      .catch(() => !stale && setFailed(true))
      .finally(() => !stale && setLoading(false));
    return () => {
      stale = true;
    };
  }, [organizationId, contactId, current]);
  const names = new Map((map?.nodes ?? []).map((p) => [p.key, p.name]));
  const centerName = map?.nodes.find((p) => p.ring === 0)?.name ?? current ?? name;
  const open = (n: string) => setTrail((t) => [...t, n]);
  return (
    <SlideOutDrawer isOpen onClose={onClose} title={centerName ? `Connections · ${centerName}` : 'Connections'} width="xl">
      <div className="p-4 md:p-6 space-y-4 text-sm" data-testid="connections">
        {trail.length > 1 && (
          <button type="button" onClick={() => setTrail((t) => t.slice(0, -1))} className="flex items-center gap-2 text-[#7fb0e0] min-h-[44px]">
            <ChevronRight className="w-4 h-4 rotate-180" /> Back
          </button>
        )}
        {!map && !failed && loading && <p className="text-gray-500">Reading the county's deed records…</p>}
        {failed && <p className="text-gray-400">Couldn’t read the connections. Close this and try again.</p>}
        {map && !map.deals && <p className="text-gray-400">This county’s records don’t list past sales, so there’s nothing to map yet.</p>}
        {map && map.deals && map.links.length === 0 && <p className="text-gray-400">No sales on file for {centerName}.</p>}
        {map && map.links.length > 0 && (
          <>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-400">
              <span>
                <span className="inline-block w-3 h-0.5 align-middle bg-[#7fb0e0] mr-1" /> a sale, arrow to the buyer
              </span>
              <span>Bigger circle: more deals</span>
              <span>Drag the names around · tap one to put it in the middle</span>
              {loading && <span className="text-[#7fb0e0]">Reading…</span>}
            </div>
            <ForceMap map={map} bodies={bodies.current} onOpen={open} centerName={centerName} />
            <div>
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
          </>
        )}
      </div>
    </SlideOutDrawer>
  );
};

/** A name's place on the map and how fast it's moving; `fx`/`fy` hold it where a finger has it. */
type Body = { x: number; y: number; vx: number; vy: number; fx?: number; fy?: number };

/** How the map moves: names push each other apart, each sale pulls its two names together, and all drift to the middle. */
const REPULSE = 9000;
const SPRING = 0.035;
const NEAR_LENGTH = 150;
const FAR_LENGTH = 110;
const GRAVITY = 0.0025;
const CENTER_GRAVITY = 0.06;
const FRICTION = 0.82;
const COOL = 0.982;
const STOP = 0.004;

const radius = (n: Node) => (n.ring === 0 ? 16 : 6 + Math.min(n.deals, 10) * 0.9);

/** One step of the physics: forces scaled by `alpha`, which cools so the map settles, and heats again when a name is dragged. */
export function stepForces(nodes: Node[], links: OwnerConnections['links'], bodies: Map<string, Body>, alpha: number) {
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
      const d2 = Math.max(dx * dx + dy * dy, 120);
      const d = Math.sqrt(d2);
      const f = REPULSE / d2;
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
    const rest = ring.get(l.from) === 0 || ring.get(l.to) === 0 ? NEAR_LENGTH : FAR_LENGTH;
    const f = SPRING * (d - rest);
    add(l.from, (dx / d) * f, (dy / d) * f);
    add(l.to, (-dx / d) * f, (-dy / d) * f);
  }
  for (const [n, b] of list) {
    const g = n.ring === 0 ? CENTER_GRAVITY : GRAVITY;
    add(n.key, (MID - b.x) * g, (MID - b.y) * g);
    if (b.fx !== undefined && b.fy !== undefined) {
      b.x = b.fx;
      b.y = b.fy;
      b.vx = 0;
      b.vy = 0;
      continue;
    }
    b.vx = (b.vx + (ax.get(n.key) ?? 0) * alpha) * FRICTION;
    b.vy = (b.vy + (ay.get(n.key) ?? 0) * alpha) * FRICTION;
    b.x = Math.min(SIZE + PAD - 20, Math.max(-PAD + 20, b.x + b.vx));
    b.y = Math.min(SIZE + PAD / 2 - 20, Math.max(-PAD / 2 + 20, b.y + b.vy));
  }
}

/**
 * The map, alive: names float into place, push apart and spring back like a web; a name can be dragged and the
 * rest follow; tapping one puts it in the middle and the map re-centres round it. Names already on the map keep
 * their places when it changes, so it moves rather than redraws.
 */
const ForceMap: React.FC<{ map: OwnerConnections; bodies: Map<string, Body>; onOpen: (name: string) => void; centerName: string }> = ({ map, bodies, onOpen, centerName }) => {
  const svg = useRef<SVGSVGElement>(null);
  const [, setFrame] = useState(0);
  const alpha = useRef(1);
  const raf = useRef<number | null>(null);
  const press = useRef<{ key: string; x: number; y: number; moved: boolean } | null>(null);
  const dragged = useRef(false);
  const [active, setActive] = useState<string | null>(null);
  const still = typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  // New names start where they're joined to the map (or on their ring), so they grow out of it.
  const seed = layout(map.nodes);
  for (const p of seed) {
    if (bodies.has(p.key)) continue;
    const partner = map.links.map((l) => (l.from === p.key ? l.to : l.to === p.key ? l.from : null)).find((k) => k && bodies.has(k));
    const from = partner ? bodies.get(partner)! : undefined;
    bodies.set(p.key, from ? { x: from.x + (Math.random() - 0.5) * 30, y: from.y + (Math.random() - 0.5) * 30, vx: 0, vy: 0 } : { x: p.x, y: p.y, vx: 0, vy: 0 });
  }

  const run = () => {
    if (still) {
      for (let i = 0; i < 300; i++) stepForces(map.nodes, map.links, bodies, 1);
      setFrame((f) => f + 1);
      return;
    }
    if (raf.current !== null) return;
    const tick = () => {
      stepForces(map.nodes, map.links, bodies, alpha.current);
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

  const toMap = (e: React.PointerEvent) => {
    const el = svg.current;
    const m = el?.getScreenCTM?.();
    if (!el || !m || !el.createSVGPoint) return null;
    const pt = el.createSVGPoint();
    pt.x = e.clientX;
    pt.y = e.clientY;
    const p = pt.matrixTransform(m.inverse());
    return { x: p.x, y: p.y };
  };
  const down = (e: React.PointerEvent, key: string) => {
    const b = bodies.get(key);
    if (!b) return;
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    press.current = { key, x: e.clientX, y: e.clientY, moved: false };
    dragged.current = false;
    b.fx = b.x;
    b.fy = b.y;
    setActive(key);
    heat(0.3);
  };
  const move = (e: React.PointerEvent) => {
    const p = press.current;
    if (!p) return;
    if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > 6) p.moved = true;
    const at = toMap(e);
    const b = bodies.get(p.key);
    if (at && b && p.moved) {
      b.fx = at.x;
      b.fy = at.y;
    }
    heat(0.3);
  };
  const up = () => {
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

  const ring = new Map(map.nodes.map((n) => [n.key, n]));
  const touching = (k: string) => !active || k === active || map.links.some((l) => (l.from === active && l.to === k) || (l.to === active && l.from === k));
  return (
    <svg
      ref={svg}
      viewBox={`${-PAD} ${-PAD / 2} ${SIZE + 2 * PAD} ${SIZE + PAD}`}
      className="w-full max-w-[760px] mx-auto block select-none"
      role="img"
      aria-label={`Sales around ${centerName}`}
      data-testid="connections-map"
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
    </svg>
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
