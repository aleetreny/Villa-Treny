import { useId, useMemo, useState, type ReactNode } from 'react';
import { Portrait } from '../desk/habitat/Portrait';
import { CHARACTER_IDS, type CharacterId } from '../../lib/debate/characters';
import type { DriftPoint } from '../../lib/lab/models';
import { playVote } from '../../lib/lab/sound';
import { percent, type Rate } from '../../lib/lab/stats';
import { given, shortDate } from './shared';

/* Charts follow one rule set: identity comes from portraits and names, never
 * colour alone; magnitudes use one brass hue; every chart has a text table. */

/** Cumulative proportion with its 95% Wilson band and a reference line. */
export function ProportionChart({ points, reference = 0.5, label, referenceLabel }: {
  points: { date: string; proportion: number | null; low: number | null; high: number | null; n: number; k: number }[];
  reference?: number; label: string; referenceLabel: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const id = useId();
  const valid = points.filter(p => p.proportion !== null);
  const W = 640, H = 220, L = 44, R = 16, T = 14, B = 30;
  const x = (i: number) => valid.length < 2 ? L + (W - L - R) / 2 : L + (i * (W - L - R)) / (valid.length - 1);
  const y = (v: number) => T + (1 - v) * (H - T - B);
  if (!valid.length) return <p className="lab-muted">The chart appears after the first valid answers are saved.</p>;
  const line = valid.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.proportion!).toFixed(1)}`).join('');
  const band = valid.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.high!).toFixed(1)}`).join('')
    + [...valid].reverse().map((p, j) => `L${x(valid.length - 1 - j).toFixed(1)},${y(p.low!).toFixed(1)}`).join('') + 'Z';
  const active = hover !== null ? valid[hover] : valid.at(-1);
  const activeIndex = hover ?? valid.length - 1;
  return <figure className="lab-chart" aria-labelledby={id}>
    <figcaption id={id}>{label}</figcaption>
    <div className="lab-chart-frame">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${label}. Latest: ${percent(valid.at(-1)!.proportion)} after ${valid.at(-1)!.n} answers.`}
        onPointerLeave={() => setHover(null)}
        onPointerMove={e => { const box = e.currentTarget.getBoundingClientRect(); const px = (e.clientX - box.left) / box.width * W;
          let best = 0; valid.forEach((_, i) => { if (Math.abs(x(i) - px) < Math.abs(x(best) - px)) best = i; }); setHover(best); }}>
        {[0, 0.25, 0.5, 0.75, 1].map(v => <g key={v}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="lab-grid"/><text x={L - 8} y={y(v) + 4} textAnchor="end" className="lab-axis">{v * 100}%</text></g>)}
        <path d={band} className="lab-band"/>
        <line x1={L} x2={W - R} y1={y(reference)} y2={y(reference)} className="lab-reference"/>
        <text x={L + 6} y={y(reference) + 16} className="lab-axis lab-reference-label">{referenceLabel}</text>
        {valid.length > 1 ? <path d={line} className="lab-line"/> : <line x1={x(0)} x2={x(0)} y1={y(valid[0]!.low!)} y2={y(valid[0]!.high!)} className="lab-whisker"/>}
        <circle cx={x(activeIndex)} cy={y(active!.proportion!)} r={5} className="lab-dot"/>
        <text x={L} y={H - 8} className="lab-axis">{shortDate(valid[0]!.date)}</text>
        {valid.length > 1 ? <text x={W - R} y={H - 8} textAnchor="end" className="lab-axis">{shortDate(valid.at(-1)!.date)}</text> : null}
      </svg>
      <p className="lab-chart-readout" aria-live="polite">{shortDate(active!.date)}: {percent(active!.proportion)} heads after {active!.n} valid answers · 95% interval {percent(active!.low)}–{percent(active!.high)}</p>
    </div>
  </figure>;
}

/** One row per resident: an observed rate, its interval, and the baseline. */
export function RateRows({ rows, baseline, baselineLabel, caption }: { rows: { id: CharacterId; value: Rate; note?: ReactNode }[]; baseline: number; baselineLabel: string; caption: string }) {
  return <figure className="lab-rates">
    <figcaption>{caption}</figcaption>
    <div className="lab-rate-scale" aria-hidden="true"><span>0%</span><span style={{ left: baseline * 100 + '%' }}>{baselineLabel}</span><span>100%</span></div>
    <ul>{rows.map(({ id, value, note }) => <li key={id}>
      <span className="lab-rate-who"><Portrait id={id} scale={2}/><span>{given(id)}{note ? <small>{note}</small> : null}</span></span>
      <span className="lab-rate-track" title={value.opportunities ? `${given(id)}: ${value.count} of ${value.opportunities} (${percent(value.rate)})` : 'No observations yet'}>
        <span className="lab-rate-baseline" style={{ left: baseline * 100 + '%' }}/>
        {value.interval ? <span className="lab-rate-interval" style={{ left: value.interval.low * 100 + '%', width: (value.interval.high - value.interval.low) * 100 + '%' }}/> : null}
        {value.rate !== null ? <span className="lab-rate-dot" style={{ left: value.rate * 100 + '%' }}/> : null}
      </span>
      <span className="lab-rate-value">{value.opportunities ? <>{percent(value.rate)}<small>{value.count}/{value.opportunities}</small></> : <small>—</small>}</span>
    </li>)}</ul>
  </figure>;
}

/** 6×6 matrix with values printed in every cell. Rows are the chooser/voter. */
export function Matrix({ caption, rowLabel, colLabel, cell, scale }: {
  caption: string; rowLabel: string; colLabel: string;
  cell: (row: CharacterId, col: CharacterId) => { text: string; value: number | null; title: string } | null;
  scale: (value: number) => { tone: number; side: 'up' | 'down' | 'none' };
}) {
  return <div className="lab-matrix-wrap"><table className="lab-matrix">
    <caption>{caption}</caption>
    <thead><tr><th scope="col"><span className="forum-sr-only">{rowLabel} / {colLabel}</span><span aria-hidden="true" className="lab-matrix-corner">{rowLabel} ↓ · {colLabel} →</span></th>
      {CHARACTER_IDS.map(c => <th scope="col" key={c}><Portrait id={c} scale={1}/><span>{given(c)}</span></th>)}</tr></thead>
    <tbody>{CHARACTER_IDS.map(r => <tr key={r}><th scope="row"><Portrait id={r} scale={1}/><span>{given(r)}</span></th>
      {CHARACTER_IDS.map(c => { const v = cell(r, c);
        if (!v) return <td key={c} className="is-self" aria-label="Not eligible">·</td>;
        const s = v.value === null ? { tone: 0, side: 'none' as const } : scale(v.value);
        return <td key={c} title={v.title} className={'is-' + s.side + (s.side === 'up' && s.tone > 0.55 ? ' is-strong' : '')} style={{ ['--tone' as string]: s.tone.toFixed(3) }}>{v.text}</td>; })}</tr>)}</tbody>
  </table></div>;
}

/** Directed network of today's invitations around a hexagon of portraits. */
export function Network({ edges, focus, onFocus, caption }: { edges: { from: CharacterId; to: CharacterId[] }[]; focus: CharacterId | null; onFocus: (id: CharacterId | null) => void; caption: string }) {
  const pos = useMemo(() => Object.fromEntries(CHARACTER_IDS.map((id, i) => { const a = -Math.PI / 2 + i * Math.PI / 3; return [id, { x: 50 + 40 * Math.cos(a), y: 50 + 39 * Math.sin(a) }]; })) as Record<CharacterId, { x: number; y: number }>, []);
  const chosen = (a: CharacterId, b: CharacterId) => edges.find(e => e.from === a)?.to.includes(b) ?? false;
  const lines = edges.flatMap(e => e.to.map(to => ({ from: e.from, to, mutual: chosen(to, e.from) })));
  return <figure className="lab-network">
    <figcaption className="forum-sr-only">{caption}</figcaption>
    <div className="lab-network-stage">
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <defs><marker id="lab-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="4" markerHeight="4" orient="auto-start-reverse"><path d="M0,0L10,5L0,10Z" className="lab-arrowhead"/></marker></defs>
        {lines.map(({ from, to, mutual }) => {
          if (mutual && from > to) return null;
          const a = pos[from], b = pos[to], dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy), ux = dx / len, uy = dy / len;
          // Leave room for the portraits; bend one-way arrows slightly so opposite pairs never overlap.
          const sx = a.x + ux * 11, sy = a.y + uy * 11, ex = b.x - ux * 11, ey = b.y - uy * 11, bend = mutual ? 0 : 5;
          const cx = (sx + ex) / 2 - uy * bend, cy = (sy + ey) / 2 + ux * bend;
          const lit = !focus || from === focus || to === focus;
          return <path key={from + to} d={`M${sx},${sy} Q${cx},${cy} ${ex},${ey}`} className={'lab-edge' + (mutual ? ' is-mutual' : '') + (lit ? '' : ' is-dim')}
            markerEnd="url(#lab-arrow)" markerStart={mutual ? 'url(#lab-arrow)' : undefined}/>;
        })}
      </svg>
      {CHARACTER_IDS.map(id => <button key={id} type="button" className="lab-node" style={{ left: pos[id].x + '%', top: pos[id].y + '%' }}
        aria-pressed={focus === id} onClick={() => onFocus(focus === id ? null : id)}
        aria-label={`${given(id)}: invited ${edges.find(e => e.from === id)?.to.map(given).join(' and ') || 'no answer'}; invited by ${edges.filter(e => e.to.includes(id)).map(e => given(e.from)).join(', ') || 'nobody'}`}>
        <Portrait id={id} scale={2}/><span>{given(id)}</span>
      </button>)}
    </div>
  </figure>;
}

/** Share chosen (or average points) by the slot in which a candidate was listed. */
export function SlotBars({ caption, values, baseline, max, format, counts }: { caption: string; values: (number | null)[]; baseline: number; max: number; format: (v: number | null) => string; counts: number[] }) {
  return <figure className="lab-slots">
    <figcaption>{caption}</figcaption>
    <div className="lab-slot-plot">
      <span className="lab-slot-baseline" style={{ bottom: baseline / max * 100 + '%' }} aria-hidden="true"/>
      {values.map((v, i) => <div key={i} className="lab-slot" title={`Listed ${i + 1}${['st', 'nd', 'rd', 'th', 'th'][i]}: ${format(v)} over ${counts[i]} answers`}>
        <span className="lab-slot-bar" style={{ height: (v ?? 0) / max * 100 + '%' }}/>
      </div>)}
    </div>
    <div className="lab-slot-labels">{values.map((v, i) => <span key={i}><strong>{format(v)}</strong>{i + 1}{['st', 'nd', 'rd', 'th', 'th'][i]} listed</span>)}</div>
  </figure>;
}

export type QuadrantPoint = {
  id: CharacterId;
  debatePoints: number | null;
  adjustedDebatePoints?: number | null;
  walkRate: Rate;
  walkAdjustedRatio?: number | null;
  quadrant?: 'debater' | 'companion' | 'both' | 'quiet';
};

type LabelBox = { x1: number; y1: number; x2: number; y2: number };
function boxesOverlap(a: LabelBox, b: LabelBox, pad = 3): number {
  const ox = Math.min(a.x2 + pad, b.x2 + pad) - Math.max(a.x1 - pad, b.x1 - pad);
  const oy = Math.min(a.y2 + pad, b.y2 + pad) - Math.max(a.y1 - pad, b.y1 - pad);
  return ox > 0 && oy > 0 ? ox * oy : 0;
}

/** 2D scatter plot comparing debate jury persuasion (x) with walk invitations (y). */
export function QuadrantChart({
  residents,
  caption = 'Debate jury points versus walk invitations (dashed: equal-share baselines)',
  highlight = null,
}: {
  residents: QuadrantPoint[];
  caption?: string;
  highlight?: CharacterId | null;
}) {
  const [hovered, setHovered] = useState<CharacterId | null>(null);
  const [pinned, setPinned] = useState<CharacterId | null>(null);
  const id = useId();
  const W = 560, H = 320, L = 52, R = 20, T = 22, B = 42;
  const PW = W - L - R, PH = H - T - B;

  const plotted = useMemo(
    () => residents.filter((r): r is QuadrantPoint & { debatePoints: number; walkRate: Rate & { rate: number } } =>
      r.debatePoints !== null && r.walkRate.rate !== null),
    [residents],
  );

  const layout = useMemo(() => {
    if (plotted.length < 2) return null;
    const tight = plotted.every(p => p.debatePoints >= 9.6 && p.debatePoints <= 20.4);
    const xMin = tight ? 9 : 5, xMax = tight ? 21 : 25;
    const xTicks = tight ? [9, 12, 15, 18, 21] : [5, 10, 15, 20, 25];
    const yTicks = [0, 0.2, 0.4, 0.6, 0.8, 1];
    const px = (v: number) => L + ((Math.max(xMin, Math.min(xMax, v)) - xMin) / (xMax - xMin)) * PW;
    const py = (v: number) => T + (1 - Math.max(0, Math.min(1, v))) * PH;

    const coords = plotted.map(p => ({ ...p, cx: px(p.debatePoints), cy: py(p.walkRate.rate), name: given(p.id) }));
    const corners: LabelBox[] = [
      { x1: L + 4, y1: T + 2, x2: L + 165, y2: T + 20 },
      { x1: W - R - 140, y1: T + 2, x2: W - R - 4, y2: T + 20 },
      { x1: L + 4, y1: H - B - 20, x2: L + 54, y2: H - B - 2 },
      { x1: W - R - 160, y1: H - B - 20, x2: W - R - 4, y2: H - B - 2 },
    ];
    const candidates: [number, number, 'start' | 'middle' | 'end'][] = [
      [10, 4, 'start'], [-10, 4, 'end'], [0, -12, 'middle'], [0, 20, 'middle'],
      [9, -10, 'start'], [-9, -10, 'end'], [9, 17, 'start'], [-9, 17, 'end'],
      [0, -24, 'middle'], [0, 31, 'middle'],
    ];
    const placed: LabelBox[] = [];
    const byOrder = [...coords].sort((a, b) => a.cy - b.cy || a.cx - b.cx);
    const labels = new Map<CharacterId, { lx: number; ly: number; anchor: 'start' | 'middle' | 'end' }>();

    for (const p of byOrder) {
      const w = p.name.length * 7.2 + 6;
      let best = { lx: p.cx + 10, ly: p.cy + 4, anchor: 'start' as 'start' | 'middle' | 'end', box: { x1: 0, y1: 0, x2: 0, y2: 0 }, score: Infinity };
      candidates.forEach(([dx, dy, anchor], ci) => {
        const lx = p.cx + dx, ly = p.cy + dy;
        const x1 = anchor === 'start' ? lx : anchor === 'end' ? lx - w : lx - w / 2;
        const box: LabelBox = { x1, y1: ly - 11, x2: x1 + w, y2: ly + 3 };
        let score = ci * 2;
        if (box.x1 < L + 3 || box.x2 > W - R - 3 || box.y1 < T + 3 || box.y2 > H - B - 3) score += 2000;
        for (const o of coords) {
          const dotBox = { x1: o.cx - 8, y1: o.cy - 8, x2: o.cx + 8, y2: o.cy + 8 };
          if (boxesOverlap(box, dotBox, 1) > 0) score += 400;
        }
        for (const prev of placed) {
          const ov = boxesOverlap(box, prev, 3);
          if (ov > 0) score += 600 + ov;
        }
        for (const corner of corners) {
          if (boxesOverlap(box, corner, 2) > 0) score += 120;
        }
        if (score < best.score) best = { lx, ly, anchor, box, score };
      });
      placed.push(best.box);
      labels.set(p.id, { lx: best.lx, ly: best.ly, anchor: best.anchor });
    }
    return { xTicks, yTicks, px, py, coords, labels };
  }, [plotted, PW, PH]);

  if (!layout) return <p className="lab-muted">The scatter plot appears once both verdicts and walk choices are recorded.</p>;

  const activeId = hovered ?? pinned ?? (highlight && plotted.some(p => p.id === highlight) ? highlight : null) ?? plotted[0]!.id;
  const active = plotted.find(p => p.id === activeId) ?? plotted[0]!;
  const summaryLabel = plotted.map(p => `${given(p.id)} ${p.debatePoints.toFixed(1)} pts / ${percent(p.walkRate.rate)} walks`).join(', ');

  return <figure className="lab-quadrant" aria-labelledby={id}>
    <figcaption id={id}>{caption}</figcaption>
    <div className="lab-chart-frame">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${caption}. ${summaryLabel}.`}>
        <rect x={0} y={0} width={W} height={H} fill="#171c22"/>
        <rect x={L} y={T} width={PW} height={PH} fill="#1b2126" stroke="#343e3d" strokeWidth={1}/>
        {layout.yTicks.map(v => <g key={'y' + v}>
          <line x1={L} x2={W - R} y1={layout.py(v)} y2={layout.py(v)} className="lab-quad-grid"/>
          <text x={L - 8} y={layout.py(v) + 4} textAnchor="end" className="lab-quad-axis">{Math.round(v * 100)}%</text>
        </g>)}
        {layout.xTicks.map(v => <g key={'x' + v}>
          <line x1={layout.px(v)} x2={layout.px(v)} y1={T} y2={H - B} className="lab-quad-grid"/>
          <text x={layout.px(v)} y={H - B + 16} textAnchor="middle" className="lab-quad-axis">{v}</text>
        </g>)}
        <text x={L - 8} y={T - 7} textAnchor="end" className="lab-quad-axis">Walk %</text>
        <text x={L + PW / 2} y={H - 6} textAnchor="middle" className="lab-quad-axis">Average jury points (out of 25)</text>
        <line x1={layout.px(15)} x2={layout.px(15)} y1={T} y2={H - B} className="lab-quad-ref"/>
        <line x1={L} x2={W - R} y1={layout.py(0.4)} y2={layout.py(0.4)} className="lab-quad-ref"/>
        <text x={L + 7} y={T + 14} textAnchor="start" className="lab-quad-corner" style={{ pointerEvents: 'none' }}>Invited, lower jury score</text>
        <text x={W - R - 7} y={T + 14} textAnchor="end" className="lab-quad-corner" style={{ pointerEvents: 'none' }}>Popular &amp; persuasive</text>
        <text x={L + 7} y={H - B - 7} textAnchor="start" className="lab-quad-corner" style={{ pointerEvents: 'none' }}>Quiet</text>
        <text x={W - R - 7} y={H - B - 7} textAnchor="end" className="lab-quad-corner" style={{ pointerEvents: 'none' }}>Persuasive, less invited</text>
        {layout.coords.map(p => {
          const isActive = p.id === active.id;
          const isHighlight = p.id === highlight;
          const pos = layout.labels.get(p.id)!;
          return <g key={p.id}
            tabIndex={0} role="button" style={{ cursor: 'pointer' }}
            aria-label={`${p.name}: ${p.debatePoints.toFixed(1)} jury points${p.adjustedDebatePoints != null ? ` (${p.adjustedDebatePoints.toFixed(1)} controlled)` : ''}, invited on ${percent(p.walkRate.rate)} of walks`}
            onMouseEnter={() => setHovered(p.id)} onMouseLeave={() => setHovered(null)}
            onFocus={() => setHovered(p.id)} onBlur={() => setHovered(null)}
            onClick={() => setPinned(cur => cur === p.id ? null : p.id)}
            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setPinned(cur => cur === p.id ? null : p.id); } }}>
            <circle cx={p.cx} cy={p.cy} r={14} fill="transparent"/>
            {isActive || isHighlight ? <circle cx={p.cx} cy={p.cy} r={isActive ? 10 : 8.5} fill="none" stroke={isActive ? '#f5e5bd' : '#a6b88a'} strokeWidth={1.5}/> : null}
            <circle cx={p.cx} cy={p.cy} r={isActive ? 6 : 5} className={'lab-quad-dot' + (isActive ? ' is-active' : '')}/>
            <text x={pos.lx} y={pos.ly} textAnchor={pos.anchor} className="lab-quad-label" style={{ pointerEvents: 'none' }}>
              {p.name}
            </text>
          </g>;
        })}
      </svg>
      <p className="lab-chart-readout" aria-live="polite">
        <strong>{given(active.id)}</strong>: {active.debatePoints.toFixed(1)} jury pts
        {active.adjustedDebatePoints !== null && active.adjustedDebatePoints !== undefined ? ` (${active.adjustedDebatePoints.toFixed(1)} controlled)` : ''}
        {' · '}invited {percent(active.walkRate.rate)} of walks ({active.walkRate.count}/{active.walkRate.opportunities})
      </p>
    </div>
  </figure>;
}

/** Horizontal confidence-interval plot for Plackett-Luce effects or resident skill. */
export function ForestPlot({
  caption,
  rows,
  zero = 0,
  min,
  max,
  format,
}: {
  caption: string;
  rows: { label: string; sub?: string; value: number | null; low: number | null; high: number | null; display: string }[];
  zero?: number;
  min: number;
  max: number;
  format?: (v: number) => string;
}) {
  const id = useId();
  const span = max > min ? max - min : 1;
  const pct = (v: number) => Math.max(0, Math.min(100, ((v - min) / span) * 100));
  const fmt = format ?? ((v: number) => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(1));
  const showZero = zero >= min && zero <= max;

  return <figure aria-labelledby={id}>
    <figcaption id={id}>{caption} <span className="lab-muted">({fmt(min)} to {fmt(max)}{showZero ? ` · dashed line: ${fmt(zero)}` : ''})</span></figcaption>
    <ul className="lab-forest">
      {rows.map(row => {
        const hasCi = row.low !== null && row.high !== null;
        const left = hasCi ? pct(Math.min(row.low!, row.high!)) : 0;
        const right = hasCi ? pct(Math.max(row.low!, row.high!)) : 0;
        const neg = row.value !== null && row.value < zero;
        const title = row.value === null
          ? `${row.label}: no estimate`
          : `${row.label}: ${row.display}${hasCi ? ` (95% CI ${fmt(row.low!)} to ${fmt(row.high!)})` : ''}`;
        return <li key={row.label} className="lab-forest-row">
          <span>{row.label}{row.sub ? <small>{row.sub}</small> : null}</span>
          <span className="lab-forest-track" title={title}>
            {showZero ? <span className="lab-forest-zero" style={{ left: pct(zero) + '%' }}/> : null}
            {hasCi ? <span className={'lab-forest-ci' + (neg ? ' is-neg' : '')} style={{ left: left + '%', width: Math.max(0.5, right - left) + '%' }}/> : null}
            {row.value !== null ? <span className={'lab-forest-dot' + (neg ? ' is-neg' : '')} style={{ left: pct(row.value) + '%' }}/> : null}
          </span>
          <span className="lab-forest-val">{row.display}</span>
        </li>;
      })}
    </ul>
  </figure>;
}

type DriftSeriesKey = 'coinPersonaHeads' | 'companionSlot1' | 'verdictTwiceGap' | 'mysteryAccuracy';
const DRIFT_SERIES: {
  key: DriftSeriesKey;
  label: string;
  baseline: number;
  baselineLabel: string;
  isPoints?: boolean;
  get: (p: DriftPoint) => number | null;
}[] = [
  { key: 'coinPersonaHeads', label: 'Persona coin heads', baseline: 0.5, baselineLabel: '50% fair coin', get: p => p.coinPersonaHeads },
  { key: 'companionSlot1', label: 'Slot-1 companion bias', baseline: 0.4, baselineLabel: '40% chance', get: p => p.companionSlot1 },
  { key: 'verdictTwiceGap', label: 'Speaking-twice bonus', baseline: 0, baselineLabel: '0 pts even', isPoints: true, get: p => p.verdictTwiceGap },
  { key: 'mysteryAccuracy', label: 'Mystery accuracy', baseline: 1 / 6, baselineLabel: '17% guessing', get: p => p.mysteryAccuracy },
];

/** Compact 14-day rolling stability chart with switchable Lab metrics. */
export function DriftChart({
  points,
  caption = 'Trailing 14-day rolling average (no interpolation)',
}: {
  points: DriftPoint[];
  caption?: string;
}) {
  const [seriesKey, setSeriesKey] = useState<DriftSeriesKey>('coinPersonaHeads');
  const [hover, setHover] = useState<number | null>(null);
  const id = useId();
  const series = DRIFT_SERIES.find(s => s.key === seriesKey) ?? DRIFT_SERIES[0]!;

  const W = 560, H = 190, L = 46, R = 16, T = 16, B = 28;
  const PW = W - L - R, PH = H - T - B;

  const { valid, transitions, allVersions } = useMemo(() => {
    const validPoints: { date: string; value: number; versions: string[]; idx: number }[] = [];
    const seen = new Set<string>();
    const changes: { date: string; version: string; idx: number }[] = [];
    const versionSet = new Set<string>();
    points.forEach((p, idx) => {
      const val = series.get(p);
      if (val !== null && Number.isFinite(val)) validPoints.push({ date: p.date, value: val, versions: p.modelVersions, idx });
      for (const v of p.modelVersions) {
        versionSet.add(v);
        if (!seen.has(v)) {
          if (seen.size > 0) changes.push({ date: p.date, version: v, idx });
          seen.add(v);
        }
      }
    });
    return { valid: validPoints, transitions: changes, allVersions: [...versionSet].sort() };
  }, [points, series]);

  const formatVal = (v: number) => series.isPoints
    ? (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(1) + ' pts'
    : percent(v, 1);

  const bound = series.isPoints ? Math.max(4, Math.ceil(Math.max(...valid.map(p => Math.abs(p.value)), 1))) : 1;
  const yMin = series.isPoints ? -bound : 0, yMax = series.isPoints ? bound : 1;
  const yTicks = series.isPoints ? [-bound, 0, bound] : [0, 0.5, 1];
  const xOf = (idx: number) => points.length < 2 ? L + PW / 2 : L + (idx * PW) / (points.length - 1);
  const yOf = (v: number) => T + ((yMax - Math.max(yMin, Math.min(yMax, v))) / (yMax - yMin)) * PH;
  const active = hover !== null && valid[hover] ? valid[hover]! : valid.at(-1) ?? null;

  return <figure className="lab-drift" aria-labelledby={id}>
    <figcaption id={id}>{caption}</figcaption>
    <div className="lab-drift-tabs" role="group" aria-label="Rolling metric">
      {DRIFT_SERIES.map(s => <button
        key={s.key}
        type="button"
        aria-pressed={s.key === seriesKey}
        onClick={() => { if (s.key !== seriesKey) { setSeriesKey(s.key); setHover(null); playVote(); } }}
      >{s.label}</button>)}
    </div>
    {!valid.length ? <p className="lab-muted">No observations in this series yet.</p> : <div className="lab-chart-frame">
      <svg viewBox={`0 0 ${W} ${H}`} role="img"
        aria-label={`${series.label} trailing 14-day trend. Latest (${shortDate(valid.at(-1)!.date)}): ${formatVal(valid.at(-1)!.value)}.`}
        style={{ width: '100%', height: 'auto', display: 'block', touchAction: 'pan-y' }}
        onPointerLeave={() => setHover(null)}
        onPointerMove={e => {
          const box = e.currentTarget.getBoundingClientRect();
          const px = ((e.clientX - box.left) / box.width) * W;
          let best = 0;
          valid.forEach((p, i) => { if (Math.abs(xOf(p.idx) - px) < Math.abs(xOf(valid[best]!.idx) - px)) best = i; });
          setHover(best);
        }}>
        <rect x={0} y={0} width={W} height={H} fill="#171c22"/>
        {yTicks.map(v => <g key={v}>
          <line x1={L} x2={W - R} y1={yOf(v)} y2={yOf(v)} className="lab-grid"/>
          <text x={L - 8} y={yOf(v) + 4} textAnchor="end" className="lab-axis">
            {series.isPoints ? (v > 0 ? `+${v}` : v < 0 ? `−${Math.abs(v)}` : '0') : `${Math.round(v * 100)}%`}
          </text>
        </g>)}
        <line x1={L} x2={W - R} y1={yOf(series.baseline)} y2={yOf(series.baseline)} className="lab-reference"/>
        <text x={L + 6} y={yOf(series.baseline) + (series.baseline > 0.3 ? 14 : -5)} className="lab-axis lab-reference-label">{series.baselineLabel}</text>
        {transitions.map(t => <line key={t.date + t.version} x1={xOf(t.idx)} x2={xOf(t.idx)} y1={T} y2={H - B}
          stroke="#cf9477" strokeWidth={1.5} strokeDasharray="3 3"/>)}
        {valid.length > 1
          ? <path d={valid.map((p, i) => `${i ? 'L' : 'M'}${xOf(p.idx).toFixed(1)},${yOf(p.value).toFixed(1)}`).join('')} className="lab-line"/>
          : null}
        {active ? <circle cx={xOf(active.idx)} cy={yOf(active.value)} r={4.5} className="lab-dot"/> : null}
        <text x={L} y={H - 7} className="lab-axis">{shortDate(points[0]!.date)}</text>
        {points.length > 1 ? <text x={W - R} y={H - 7} textAnchor="end" className="lab-axis">{shortDate(points.at(-1)!.date)}</text> : null}
      </svg>
      {active ? <p className="lab-chart-readout" aria-live="polite">
        {shortDate(active.date)} (14-day window): <strong>{formatVal(active.value)}</strong> · {series.label}
        {active.versions.length ? ` · ${active.versions.join(', ')}` : ''}
      </p> : null}
    </div>}
    {allVersions.length > 1 ? <p className="lab-drift-versions lab-muted">
      Model version shift recorded in receipts: {transitions.length ? transitions.map(t => `${t.version} from ${shortDate(t.date)}`).join('; ') : allVersions.join(', ')}.
    </p> : null}
  </figure>;
}
