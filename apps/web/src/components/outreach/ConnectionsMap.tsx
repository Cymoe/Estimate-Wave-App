import React, { useEffect, useState } from 'react';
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

/** Where a name goes: under the circle, or for the outer ring, on the far side of it, away from the middle. */
function labelAt(p: Placed): { x: number; y: number; textAnchor: 'start' | 'middle' | 'end' } {
  if (p.ring !== 2 || p.angle === undefined) return { x: p.x, y: p.y + p.r + 16, textAnchor: 'middle' };
  const c = Math.cos(p.angle);
  const s = Math.sin(p.angle);
  // Near the top or bottom, above or below; otherwise beside, on the outer side.
  if (Math.abs(c) < 0.35) return { x: p.x, y: s < 0 ? p.y - p.r - 5 : p.y + p.r + 12, textAnchor: 'middle' };
  return { x: p.x + (c > 0 ? p.r + 4 : -p.r - 4), y: p.y + 4, textAnchor: c > 0 ? 'start' : 'end' };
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
  const current = trail[trail.length - 1];
  useEffect(() => {
    let stale = false;
    setMap(null);
    setFailed(false);
    outreachAPI
      .connections(organizationId, contactId, current)
      .then((m) => !stale && setMap(m))
      .catch(() => !stale && setFailed(true));
    return () => {
      stale = true;
    };
  }, [organizationId, contactId, current]);
  const placed = map ? layout(map.nodes) : [];
  const at = new Map(placed.map((p) => [p.key, p]));
  const names = new Map(placed.map((p) => [p.key, p.name]));
  const centerName = placed.find((p) => p.ring === 0)?.name ?? current ?? name;
  const open = (n: string) => setTrail((t) => [...t, n]);
  return (
    <SlideOutDrawer isOpen onClose={onClose} title={centerName ? `Connections · ${centerName}` : 'Connections'} width="lg">
      <div className="p-4 md:p-6 space-y-4 text-sm" data-testid="connections">
        {trail.length > 1 && (
          <button type="button" onClick={() => setTrail((t) => t.slice(0, -1))} className="flex items-center gap-2 text-[#7fb0e0] min-h-[44px]">
            <ChevronRight className="w-4 h-4 rotate-180" /> Back
          </button>
        )}
        {!map && !failed && <p className="text-gray-500">Reading the county's deed records…</p>}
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
              <span>Tap a name to put it in the middle</span>
            </div>
            <svg viewBox={`${-PAD} ${-PAD / 2} ${SIZE + 2 * PAD} ${SIZE + PAD}`} className="w-full max-w-[720px] mx-auto block" role="img" aria-label={`Sales around ${centerName}`} data-testid="connections-map">
              <defs>
                <marker id="arrow-near" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                  <path d="M0,0 L10,5 L0,10 z" fill="#7fb0e0" />
                </marker>
                <marker id="arrow-far" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                  <path d="M0,0 L10,5 L0,10 z" fill="#6b7280" />
                </marker>
              </defs>
              {map.links.map((l, i) => {
                const [a, b] = [at.get(l.from), at.get(l.to)];
                if (!a || !b) return null;
                // Stop the line at the edge of each circle, so the arrow shows.
                const dx = b.x - a.x;
                const dy = b.y - a.y;
                const len = Math.hypot(dx, dy) || 1;
                const near = a.ring === 0 || b.ring === 0;
                return (
                  <line
                    key={`${l.from}-${l.to}-${i}`}
                    x1={a.x + (dx / len) * a.r}
                    y1={a.y + (dy / len) * a.r}
                    x2={b.x - (dx / len) * (b.r + 2)}
                    y2={b.y - (dy / len) * (b.r + 2)}
                    stroke={near ? '#7fb0e0' : '#6b7280'}
                    strokeWidth={near ? 1.8 : 1.2}
                    strokeOpacity={near ? 0.9 : 0.7}
                    markerEnd={`url(#arrow-${near ? 'near' : 'far'})`}
                  />
                );
              })}
              {placed.map((p) => (
                <g
                  key={p.key}
                  role="button"
                  tabIndex={0}
                  onClick={() => p.ring !== 0 && open(p.name)}
                  onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && p.ring !== 0 && open(p.name)}
                  className={p.ring === 0 ? '' : 'cursor-pointer'}
                  data-testid="connections-node"
                  data-ring={p.ring}
                >
                  <title>{`${p.name} · ${p.deals} ${p.deals === 1 ? 'deal' : 'deals'}`}</title>
                  <circle cx={p.x} cy={p.y} r={p.r} fill={p.ring === 0 ? '#336699' : p.ring === 1 ? '#1E3A55' : '#262626'} stroke={p.ring === 2 ? '#4b5563' : '#7fb0e0'} strokeWidth={p.ring === 0 ? 2 : 1.2} />
                  <text {...labelAt(p)} fontSize={p.ring === 0 ? 17 : p.ring === 1 ? 14 : 12} fontWeight={p.ring === 0 ? 600 : 400} fill={p.ring === 2 ? '#9ca3af' : '#e5e7eb'} style={{ paintOrder: 'stroke', stroke: '#121212', strokeWidth: 3 }}>
                    {short(p.name)}
                  </text>
                </g>
              ))}
            </svg>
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

const NameButton: React.FC<{ name: string; onOpen: (name: string) => void; center: boolean }> = ({ name, onOpen, center }) =>
  center ? (
    <span className="text-white font-medium">{name}</span>
  ) : (
    <button type="button" onClick={() => onOpen(name)} className="text-[#7fb0e0] underline underline-offset-2 hover:text-white">
      {name}
    </button>
  );
