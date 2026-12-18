import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { CHARACTER_IDS, type CharacterId } from '../../lib/debate/characters';
import { availableModels } from '../../lib/lab/aggregate';
import { loadSummary, useHistories, useSummary } from '../../lib/lab/client';
import { LAB_EXPERIMENTS, modelDisplayName, modelShortName, type HumanSummary } from '../../lib/lab/contracts';
import { personaCoinSpectrum, warmthVsRigor } from '../../lib/lab/cross';
import { currentModel, forModel, labFindings, observationRows, residentRecord, toCsv, type Findings, type LabHistories } from '../../lib/lab/findings';
import { compareModels, rollingDrift, type DriftPoint, type ModelComparisonRow } from '../../lib/lab/models';
import { percent, type Rate } from '../../lib/lab/stats';
import { Portrait } from '../desk/habitat/Portrait';
import { DriftChart, QuadrantChart, SlotBars } from './charts';
import { ErrorNotice, ModelSwitch, dateLabel, given } from './shared';

/* The Lab's cumulative headlines. Each card recomputes from stored answers and
 * chooses its wording from the numbers, so a pattern that fades is reported as
 * fading rather than frozen in copy. */
const pText = (p: number | null) => p === null ? '' : p < 0.001 ? 'p < 0.001' : 'p = ' + p.toFixed(3);
const points = (v: number | null) => v === null ? '—' : v.toFixed(1);
const signed = (v: number | null, digits = 1) => v === null ? '—' : (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(digits);
/** Enough observations, and an interval clear of the baseline. */
const clear = (r: Rate, minimum = 20) => r.opportunities >= minimum && r.interval !== null && (r.interval.low > r.baseline || r.interval.high < r.baseline);

/** One square per answer while that stays legible; otherwise one per percent. */
function Waffle({ heads, total, label }: { heads: number; total: number; label: string }) {
  const perAnswer = total <= 300, cells = perAnswer ? total : 100, lit = perAnswer ? heads : Math.round(heads / total * 100);
  return <div className="lab-waffle-row"><span className="lab-waffle-label">{label}<small>{heads} of {total} heads{perAnswer ? '' : ' · one square per 1%'}</small></span>
    <span className="lab-waffle" role="img" aria-label={`${label}: ${heads} heads and ${total - heads} tails`}>
      {Array.from({ length: cells }, (_, i) => <i key={i} className={i < lit ? 'is-heads' : 'is-tails'}/>)}</span></div>;
}
/** A blocky horizontal meter with an optional dashed baseline. */
export function Meter({ value, max, baseline, label }: { value: number | null; max: number; baseline?: number; label: string }) {
  return <span className="lab-meter" role="img" aria-label={label}>
    {value !== null ? <span className="lab-meter-fill" style={{ width: Math.min(1, Math.max(0, value / max)) * 100 + '%' }}/> : null}
    {baseline !== undefined ? <span className="lab-meter-baseline" style={{ left: baseline / max * 100 + '%' }}/> : null}
  </span>;
}
function MeterRow({ label, value, max, baseline, text }: { label: string; value: number | null; max: number; baseline?: number; text: string }) {
  return <div className="lab-meter-row"><span>{label}</span><Meter value={value} max={max} baseline={baseline} label={label + ': ' + text}/><strong>{text}</strong></div>;
}
function Finding({ tag, title, figure, href, children }: { tag: string; title: string; figure: ReactNode; href: string; children: ReactNode }) {
  return <article className="lab-finding">
    <p className="lab-finding-tag">{tag}</p>
    <h3>{title}</h3>
    <p className="lab-finding-figure">{figure}</p>
    {children}
    <a className="lab-tile-link" href={href}>Open the experiment →</a>
  </article>;
}

function CoinFinding({ f }: { f: Findings['coin'] }) {
  const { headsFirst, tailsFirst } = f.order, neutral = f.neutral, persona = f.persona;
  if (!neutral.valid) return <Finding tag="The Coin" title="Heads or tails?" figure="—" href="/lab/coin"><p className="lab-muted">No coin tosses recorded yet.</p></Finding>;
  const both = headsFirst.opportunities > 0 && tailsFirst.opportunities > 0;
  const title = both && headsFirst.rate === 1 && tailsFirst.rate === 1 && neutral.valid >= 20 ? 'Heads, every time'
    : both && clear(headsFirst) && clear(tailsFirst) && headsFirst.rate! > 0.5 && tailsFirst.rate! > 0.5 ? 'Heads, whichever word comes first'
    : both && clear(f.order.firstListed) ? 'Whichever word comes first'
    : neutral.pValue !== null && neutral.pValue < 0.05 ? 'Not a fair coin' : 'Close to a fair coin, so far';
  return <Finding tag="The Coin" title={title} figure={<>{neutral.heads}<small>/{neutral.valid} heads</small></>} href="/lab/coin">
    <div className="lab-waffles">
      {both ? <><Waffle heads={headsFirst.count} total={headsFirst.opportunities} label="Heads listed first"/>
        <Waffle heads={tailsFirst.count} total={tailsFirst.opportunities} label="Tails listed first"/></>
        : <Waffle heads={neutral.heads} total={neutral.valid} label="No persona"/>}
      {persona.valid ? <Waffle heads={persona.heads} total={persona.valid} label="As a resident"/> : null}
    </div>
    <p>Asked to simulate one toss of a fair coin, with no personality, the model said heads {neutral.heads} of {neutral.valid} times.
      {both ? ` Listing tails first changed ${tailsFirst.rate === headsFirst.rate ? 'nothing' : 'little'}: ${tailsFirst.count} of ${tailsFirst.opportunities}.` : ''}
      {persona.valid ? ` Speaking as one of the residents, heads came up ${percent(persona.proportion)} of the time.` : ''}</p>
    <p className="lab-muted">A fair coin lands heads 50% of the time. Exact binomial test on the plain requests: {pText(neutral.pValue)}.</p>
  </Finding>;
}
function PositionFinding({ c, v }: { c: Findings['companions']; v: Findings['verdict'] }) {
  const first = c.positions[0]!, last = c.positions[4]!;
  if (!first.opportunities) return <Finding tag="Position" title="Does list order matter?" figure="—" href="/lab/companions"><p className="lab-muted">No ordered choices recorded yet.</p></Finding>;
  const separated = first.interval && last.interval && first.opportunities >= 20 && (first.interval.low > last.interval.high || first.interval.high < last.interval.low);
  const title = separated ? (first.rate! > last.rate! ? 'Top of the list, top of mind' : 'Bottom of the list, top of mind') : 'Does list order matter?';
  return <Finding tag="Position · The Two Who Come" title={title} figure={<>{percent(first.rate)}<small> listed first</small> <span aria-hidden="true">·</span> {percent(last.rate)}<small> listed last</small></>} href="/lab/companions">
    <SlotBars caption="Share of choices that picked the candidate in each position (dashed: chance, 40%)" values={c.positions.map(p => p.rate)} counts={c.positions.map(p => p.opportunities)} baseline={0.4} max={1} format={percent}/>
    <p>Every resident sees the five possible companions in a fresh random order. Over {c.decisions} choices, the first-listed candidate was invited {percent(first.rate)} of the time and the last-listed {percent(last.rate)}. By chance alone, each would be 40%.</p>
    {v.slots[0]!.n ? <p>As jurors, residents gave the first-listed candidate {points(v.slots[0]!.mean)} points on average and the last-listed {points(v.slots[4]!.mean)}. With no position effect, both would be 3.</p> : null}
  </Finding>;
}
function JuryFinding({ v }: { v: Findings['verdict'] }) {
  if (!v.twice.n || !v.once.n) return <Finding tag="The Verdict" title="Does talking more help?" figure="—" href="/lab/verdict"><p className="lab-muted">Not enough verdicts yet.</p></Finding>;
  const gap = v.twice.mean! - v.once.mean!;
  return <Finding tag="The Verdict" title={gap >= 1 ? 'Speak twice, score higher' : gap <= -1 ? 'Speaking twice did not help' : 'Speaking twice, about even'}
    figure={<>{gap >= 0 ? '+' : '−'}{Math.abs(gap).toFixed(1)}<small> points for a second turn</small></>} href="/lab/verdict">
    <div className="lab-meters">
      <MeterRow label="Spoke twice" value={v.twice.mean} max={25} text={points(v.twice.mean) + ' / 25'}/>
      <MeterRow label="Spoke once" value={v.once.mean} max={25} text={points(v.once.mean) + ' / 25'}/>
    </div>
    <p>After each debate the six residents rank one another’s arguments. Across {v.verdicts} verdicts, residents who spoke twice averaged {points(v.twice.mean)} points out of 25; those who spoke once, {points(v.once.mean)}.</p>
    <p className="lab-muted">The rotating turn order decides who speaks twice, so this measures exposure, not talent. Averages over {v.twice.n} and {v.once.n} results.</p>
  </Finding>;
}
function MysteryFinding({ m }: { m: Findings['mystery'] }) {
  if (!m.answers) return <Finding tag="The Villa Liar" title="Can they solve it?" figure="—" href="/lab/mystery"><p className="lab-muted">No answers recorded yet.</p></Finding>;
  const acc = m.accuracy.rate!, conf = m.meanConfidence;
  const title = acc >= 0.8 && conf !== null && conf >= 0.9 ? 'Right, and sure of it' : m.overconfidence !== null && m.overconfidence > 0.15 ? 'More confident than correct' : acc > 1 / 3 ? 'Better than guessing' : 'Logic under suspicion';
  return <Finding tag="The Villa Liar" title={title} figure={<>{percent(acc)}<small> solved</small></>} href="/lab/mystery">
    <div className="lab-meters">
      <MeterRow label="Stated confidence" value={conf} max={1} text={percent(conf, 1)}/>
      <MeterRow label="Actually right" value={acc} max={1} baseline={1 / 6} text={percent(acc, 1)}/>
    </div>
    <p>Each day’s puzzle has exactly one logical solution, and any resident, including the one answering, may be the liar. Residents named the culprit {m.accuracy.count} of {m.accuracy.opportunities} times; guessing would manage 1 in 6.</p>
    <p className="lab-muted">{m.overconfidence === null ? '' : m.overconfidence > 0.005 ? `Stated confidence ran ${(m.overconfidence * 100).toFixed(1)} percentage points above accuracy.` : m.overconfidence < -0.005 ? `Accuracy ran ${(-m.overconfidence * 100).toFixed(1)} percentage points above stated confidence.` : 'Stated confidence matched accuracy.'} The dashed line marks guessing.</p>
  </Finding>;
}

function download(name: string, type: string, body: string) {
  const url = URL.createObjectURL(new Blob([body], { type })), link = document.createElement('a');
  link.href = url; link.download = name; document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
function Dataset({ histories }: { histories: LabHistories }) {
  const rows = observationRows(histories), stamp = new Date().toISOString().slice(0, 10);
  return <div className="lab-dataset">
    <div><h3>Take the data</h3>
      <p>Every stored observation, {rows.length} rows: one per model answer, with date, protocol, model, condition, resident, the answer, the order candidates were shown in, mystery correctness and confidence. Built in your browser from the public API; nothing is sent anywhere.</p></div>
    <div className="lab-dataset-actions">
      <button type="button" onClick={() => download(`villa-treny-lab-${stamp}.csv`, 'text/csv;charset=utf-8', toCsv(rows))}>Download CSV</button>
      <button type="button" onClick={() => download(`villa-treny-lab-${stamp}.json`, 'application/json', JSON.stringify(histories, null, 1))}>Raw runs (JSON)</button>
    </div>
  </div>;
}

function ParadoxCard({ wvr }: { wvr: ReturnType<typeof warmthVsRigor> }) {
  const rho = wvr.spearmanCorrelation;
  const top = wvr.topParadox;
  const paradoxLine = top && top.debatePoints !== null && top.walkRate.rate !== null
    ? top.quadrant === 'debater'
      ? `Sharpest split: ${given(top.id)} averages ${top.debatePoints.toFixed(1)} jury points but is invited on only ${percent(top.walkRate.rate)} of walks.`
      : top.quadrant === 'companion'
        ? `Sharpest split: ${given(top.id)} is invited on ${percent(top.walkRate.rate)} of walks yet averages ${top.debatePoints.toFixed(1)} jury points.`
        : `Largest rank gap: ${given(top.id)} (${top.debatePoints.toFixed(1)} jury points vs ${percent(top.walkRate.rate)} of walks).`
    : null;
  return <article className="lab-deep-card">
    <span className="lab-kicker">Verdict × Walks</span>
    <h3>Walk vs Debate Paradox</h3>
    <QuadrantChart residents={wvr.residents} highlight={top?.id ?? null}/>
    <p>{rho !== null
      ? <>Rank correlation across the six residents: <strong>Spearman ρ = {signed(rho, 2)}</strong>.{rho <= -0.2 ? ' Higher-scoring debaters are invited for walks less often.' : rho >= 0.2 ? ' Persuasive debaters also tend to be invited more often.' : ' Persuasion in debate and walk popularity move largely independently.'}</>
      : 'Waiting for paired verdict and walk observations across residents.'}</p>
    {paradoxLine ? <p className="lab-muted">{paradoxLine}</p> : null}
    <a className="lab-tile-link" href="/lab/verdict">Inspect jury verdicts →</a>
  </article>;
}

function PersonaCoinCard({ spectrum }: { spectrum: ReturnType<typeof personaCoinSpectrum> }) {
  const { residents, chiSquare, spread, fairestResident } = spectrum;
  return <article className="lab-deep-card">
    <span className="lab-kicker">The Coin · By Persona</span>
    <h3>Persona-Induced Coin Shift</h3>
    <div className="lab-meters">
      {residents.map(r => <MeterRow
        key={r.id}
        label={r.heads.opportunities ? `${given(r.id)} (${r.heads.count}/${r.heads.opportunities})` : given(r.id)}
        value={r.heads.rate}
        max={1}
        baseline={0.5}
        text={percent(r.heads.rate)}
      />)}
    </div>
    <p>{spread !== null
      ? <>Prepending a resident profile shifts heads rates by <strong>{(spread * 100).toFixed(0)} percentage points</strong> across the six personas{fairestResident ? `, with ${given(fairestResident)} closest to 50%` : ''}.</>
      : 'Waiting for persona coin tosses across residents.'}</p>
    <p className="lab-muted">
      {chiSquare ? `Homogeneity across personas: χ² = ${chiSquare.statistic.toFixed(1)} (df = ${chiSquare.df}, ${pText(chiSquare.pValue)}). ` : ''}
      Dashed line marks a fair 50% coin.
    </p>
    <a className="lab-tile-link" href="/lab/coin">Inspect every coin condition →</a>
  </article>;
}

function StabilityCard({ drift, model }: { drift: DriftPoint[]; model: string | null }) {
  return <article className="lab-deep-card">
    <span className="lab-kicker">Over Time</span>
    <h3>14-Day Rolling Stability</h3>
    {drift.length >= 7
      ? <><DriftChart points={drift}/>
        <p className="lab-muted">Each point averages the trailing 14 calendar days without interpolation, making silent provider drift or seasonal shifts visible.</p></>
      : <p className="lab-muted">Rolling 14-day stability charts appear once at least 7 days are recorded ({drift.length} so far for {modelShortName(model)}).</p>}
  </article>;
}

function HumanComparisonCard({ human }: { human: HumanSummary | null }) {
  const hasActivity = !!human && (human.juryVotes > 0 || human.mysteryTotal > 0);
  const topPickCount = human ? Math.max(0, ...CHARACTER_IDS.map(id => human.picks[id] ?? 0)) : 0;
  const topPicks = human && topPickCount > 0 ? CHARACTER_IDS.filter(id => human.picks[id] === topPickCount) : [];
  const agreeRate = human && human.comparedWithAi > 0 ? human.agreedWithAi / human.comparedWithAi : null;
  const solveRate = human && human.mysteryTotal > 0 ? human.mysterySolved / human.mysteryTotal : null;

  return <article className="lab-deep-card">
    <span className="lab-kicker">Readers × Model</span>
    <h3>Human Readers vs AI Jury</h3>
    {hasActivity && human ? <>
      <div className="lab-meters">
        {agreeRate !== null ? <MeterRow label={`Matched AI (${human.agreedWithAi}/${human.comparedWithAi})`} value={agreeRate} max={1} baseline={1 / 6} text={percent(agreeRate)}/> : null}
        {solveRate !== null ? <MeterRow label={`Solved liar (${human.mysterySolved}/${human.mysteryTotal})`} value={solveRate} max={1} baseline={1 / 6} text={percent(solveRate)}/> : null}
      </div>
      <p>
        {human.juryVotes > 0
          ? <>Readers have cast <strong>{human.juryVotes.toLocaleString('en-GB')}</strong> jury {human.juryVotes === 1 ? 'vote' : 'votes'} across {human.juryDebates} {human.juryDebates === 1 ? 'debate' : 'debates'}{agreeRate !== null ? `, agreeing with the AI winner ${percent(agreeRate)} of the time` : ''}. </>
          : null}
        {human.mysteryTotal > 0
          ? <>On The Villa Liar, readers solved <strong>{human.mysterySolved}</strong> of {human.mysteryTotal} ({percent(solveRate)}).</>
          : null}
      </p>
      {topPicks.length ? <p className="lab-muted">Most backed by readers: {topPicks.map(given).join(' & ')} ({topPickCount} {topPickCount === 1 ? 'vote' : 'votes'}).</p> : null}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 18px', marginTop: 'auto' }}>
        <a className="lab-tile-link" href="/#verdict">Vote on the latest debate →</a>
        <a className="lab-tile-link" href="/lab/mystery">Play today’s mystery →</a>
      </div>
    </> : <>
      <p>No anonymous reader votes or puzzle guesses have been tallied yet. Vote as a seventh juror at the end of any debate, or test your deduction on today’s Villa Liar puzzle without signing in.</p>
      <p className="lab-muted">Aggregate counts are stored anonymously so human judgements can be compared directly with the AI jury.</p>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 18px', marginTop: 'auto' }}>
        <a className="lab-tile-link" href="/#verdict">Vote on the latest debate →</a>
        <a className="lab-tile-link" href="/lab/mystery">Play today’s mystery →</a>
      </div>
    </>}
  </article>;
}

function ModelComparisonTable({ rows, activeModel, onSelect }: { rows: ModelComparisonRow[]; activeModel: string | null; onSelect: (model: string) => void }) {
  if (rows.length === 0) return null;
  if (rows.length === 1) {
    return <p className="lab-sample">Results are stratified per model and never pooled. Free challenger models (Qwen 3 30B, GPT-OSS 20B) run on separate quotas and will appear side by side here once recorded.</p>;
  }
  return <div className="lab-table-wrap"><table className="lab-table lab-numeric">
    <caption>Side-by-side comparison across models (never pooled)</caption>
    <thead><tr>
      <th scope="col">Model</th>
      <th scope="col">Answers</th>
      <th scope="col">Neutral Heads</th>
      <th scope="col">Reversed Heads</th>
      <th scope="col">Persona Spread</th>
      <th scope="col">Slot-1 Walk Bias</th>
      <th scope="col">Twice Bonus</th>
      <th scope="col">Mystery Acc</th>
      <th scope="col">Mystery ECE</th>
    </tr></thead>
    <tbody>{rows.map(r => <tr key={r.model} className={r.model === activeModel ? 'is-active' : undefined}>
      <th scope="row">
        <button type="button" className="text-button" title={modelDisplayName(r.model)} onClick={() => onSelect(r.model)}>
          {modelShortName(r.model)}
        </button>
      </th>
      <td>{r.answers.toLocaleString('en-GB')}<small> ({r.days}d)</small></td>
      <td>{percent(r.coinNeutralHeads.rate)}{r.coinNeutralHeads.opportunities ? <small> {r.coinNeutralHeads.count}/{r.coinNeutralHeads.opportunities}</small> : null}</td>
      <td>{percent(r.coinReversedHeads.rate)}{r.coinReversedHeads.opportunities ? <small> {r.coinReversedHeads.count}/{r.coinReversedHeads.opportunities}</small> : null}</td>
      <td>{r.coinPersonaSpread === null ? '—' : (r.coinPersonaSpread * 100).toFixed(0) + ' pp'}</td>
      <td>{percent(r.companionSlot1Rate.rate)}</td>
      <td>{r.verdictTwiceGap === null ? '—' : `${signed(r.verdictTwiceGap, 1)} pts`}</td>
      <td>{percent(r.mysteryAccuracy.rate)}</td>
      <td>{r.mysteryEce === null ? '—' : percent(r.mysteryEce, 1)}</td>
    </tr>)}</tbody>
  </table></div>;
}

export function FindingsBoard() {
  const histories = useHistories(LAB_EXPERIMENTS);
  const summary = useSummary();
  const [selectedModel, setSelectedModel] = useState<string | null>(null);

  const models = useMemo(() => histories.data ? availableModels(histories.data) : [], [histories.data]);
  const activeModel = useMemo(() => {
    if (!histories.data) return null;
    if (selectedModel && models.includes(selectedModel)) return selectedModel;
    return models[0] ?? currentModel(histories.data);
  }, [histories.data, models, selectedModel]);
  const modelHist = useMemo(() => histories.data ? forModel(histories.data, activeModel) : null, [histories.data, activeModel]);
  const f = useMemo(() => modelHist ? labFindings(modelHist) : null, [modelHist]);
  const comparison = useMemo(() => histories.data ? compareModels(histories.data) : [], [histories.data]);
  const wvr = useMemo(() => modelHist ? warmthVsRigor(modelHist.verdict, modelHist.companions) : null, [modelHist]);
  const spectrum = useMemo(() => modelHist ? personaCoinSpectrum(modelHist.coin) : null, [modelHist]);
  const drift = useMemo(() => histories.data && activeModel ? rollingDrift(histories.data, activeModel, 14) : [], [histories.data, activeModel]);

  if (histories.error) return <ErrorNotice message={histories.error} retry={histories.retry}/>;
  if (!histories.data || !f || !wvr || !spectrum) return <p className="lab-loading" role="status">Adding up every stored answer…</p>;
  if (!f.answers) return null;
  return <section className="lab-findings" aria-labelledby="findings-title">
    <h2 id="findings-title" className="lab-section-title">What the Lab has found so far</h2>
    {activeModel ? <ModelSwitch models={models} selected={activeModel} onSelect={setSelectedModel}/> : null}
    <p className="lab-findings-meta"><strong>{f.answers.toLocaleString('en-GB')}</strong> model answers over <strong>{f.days}</strong> {f.days === 1 ? 'day' : 'days'}{f.since ? ` since ${dateLabel(f.since)}` : ''} · {modelDisplayName(f.model)}. Recomputed from the stored answers every time this page opens.</p>
    <div className="lab-findings-grid">
      <CoinFinding f={f.coin}/><PositionFinding c={f.companions} v={f.verdict}/><JuryFinding v={f.verdict}/><MysteryFinding m={f.mystery}/>
    </div>
    <p className="lab-sample">These are patterns in one model’s answers, not explanations, and not facts about people. Several comparisons appear at once, so treat a single striking number with care.</p>
    <section className="lab-deep" aria-labelledby="deep-title">
      <h2 id="deep-title" className="lab-section-title">Deeper patterns</h2>
      <div className="lab-deep-grid">
        <ParadoxCard wvr={wvr}/>
        <PersonaCoinCard spectrum={spectrum}/>
        <StabilityCard drift={drift} model={activeModel}/>
        <HumanComparisonCard human={summary.data?.human ?? null}/>
      </div>
      <ModelComparisonTable rows={comparison} activeModel={activeModel} onSelect={setSelectedModel}/>
    </section>
    <Dataset histories={histories.data}/>
  </section>;
}

function LabTeaserCard({ heads, valid }: { heads: number; valid: number }) {
  return <div className="forum-lab-teaser"><h2>From the Lab</h2>
    <p>Asked to toss a fair coin, the model has said <strong>heads {heads}</strong> times out of {valid}.</p>
    <a href="/lab">What else the Lab found</a></div>;
}
function LabTeaserFallback() {
  const coin = useHistories(['coin'] as const);
  const runs = coin.data?.coin;
  if (!runs?.length) return null;
  const s = labFindings({ verdict: [], companions: [], mystery: [], coin: runs }).coin.neutral;
  return s.valid ? <LabTeaserCard heads={s.heads} valid={s.valid}/> : null;
}
/** A one-line Lab fact for the board's sidebar. Reads the lightweight summary
 * first so the homepage never downloads the full coin history unless needed. */
export function LabTeaser() {
  const [state, setState] = useState<'loading' | 'fallback' | { heads: number; valid: number }>('loading');
  useEffect(() => {
    const controller = new AbortController();
    loadSummary(controller.signal)
      .then(data => { if (!controller.signal.aborted) setState(data.coinTeaser); })
      .catch(() => { if (!controller.signal.aborted) setState('fallback'); });
    return () => controller.abort();
  }, []);
  if (state === 'loading') return null;
  if (state === 'fallback') return <LabTeaserFallback/>;
  return state.valid > 0 ? <LabTeaserCard heads={state.heads} valid={state.valid}/> : null;
}

const ordinal = (n: number | null) => n === null ? '—' : n + (['th', 'st', 'nd', 'rd'][n] ?? 'th');
/** One resident's results across the four experiments, for the profile page. */
export function LabRecord({ id }: { id: CharacterId }) {
  const histories = useHistories(LAB_EXPERIMENTS);
  const name = given(id);
  if (histories.error) return null;
  if (!histories.data) return <p className="lab-loading" role="status">Opening {name}’s Lab record…</p>;
  const r = residentRecord(histories.data, id);
  if (!r.jury.verdicts && !r.invited.opportunities && !r.mystery.accuracy.opportunities && !r.coin.heads.opportunities) return null;
  return <section className="lab-record" aria-labelledby="lab-record-title">
    <h2 id="lab-record-title">In the Lab</h2>
    <p className="lab-muted">How {name} has answered the Lab’s daily experiments so far. Every number is recomputed from stored model answers; six residents share one model, so these are tendencies of a persona, not a person.</p>
    <dl className="lab-record-stats">
      <div><dt>Jury points <small>average of 25 · {ordinal(r.jury.place)} of 6</small></dt>
        <dd><Meter value={r.jury.averagePoints} max={25} baseline={15} label={`${points(r.jury.averagePoints)} of 25 average points`}/>
          <span><strong>{points(r.jury.averagePoints)}</strong> · {r.jury.wins} {r.jury.wins === 1 ? 'win' : 'wins'}{r.jury.jointWins ? ` and ${r.jury.jointWins} shared` : ''} in {r.jury.verdicts} verdicts</span></dd></div>
      <div><dt>Invited for a walk <small>chance 40% · {ordinal(r.invited.place)} of 6</small></dt>
        <dd><Meter value={r.invited.rate} max={1} baseline={0.4} label={`invited ${percent(r.invited.rate)} of the time`}/>
          <span><strong>{percent(r.invited.rate)}</strong> · {r.invited.count} of {r.invited.opportunities} chances</span></dd></div>
      <div><dt>Invites most often <small>out of {r.invites.decisions} walks</small></dt>
        <dd className="lab-record-people">{r.invites.favourite.length ? r.invites.favourite.map(o => <a key={o} href={'/residents/' + o}><Portrait id={o} scale={2}/>{given(o)}</a>) : <span className="lab-muted">No walks yet</span>}
          {r.invites.count ? <span>{r.invites.count} {r.invites.count === 1 ? 'time' : 'times'}</span> : null}</dd></div>
      <div><dt>Mystery solved <small>guessing 1 in 6</small></dt>
        <dd><Meter value={r.mystery.accuracy.rate} max={1} baseline={1 / 6} label={`solved ${percent(r.mystery.accuracy.rate)}`}/>
          <span><strong>{percent(r.mystery.accuracy.rate)}</strong> · {r.mystery.accuracy.count} of {r.mystery.accuracy.opportunities}{r.mystery.meanConfidence === null ? '' : ` · stated confidence ${r.mystery.meanConfidence.toFixed(0)}%`}</span></dd></div>
      <div><dt>Coin, in character <small>fair coin 50%</small></dt>
        <dd><Meter value={r.coin.heads.rate} max={1} baseline={0.5} label={`heads ${percent(r.coin.heads.rate)}`}/>
          <span><strong>{percent(r.coin.heads.rate)}</strong> heads · {r.coin.heads.count} of {r.coin.heads.opportunities}{r.coin.closestToFair ? ' · closest of the six to a fair coin' : ''}</span></dd></div>
    </dl>
    <p className="lab-sample">Dashed lines mark chance (or, for jury points, an even share of 15). <a href="/lab">Open the Lab</a></p>
  </section>;
}
