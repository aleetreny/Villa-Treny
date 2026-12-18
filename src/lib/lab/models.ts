import { CHARACTER_IDS, type CharacterId } from '../debate/characters';
import { availableModels, CALIBRATION_BINS, coinSummary, decisions, GUESS_BASELINE, PICK_BASELINE,
  predictions, randomOrderRuns, verdictOf, type MysteryPrediction } from './aggregate';
import { ballotIssues, LAB_EXPERIMENTS, verdictInputSchema, type Ballot, type LabRun } from './contracts';
import { forModel, type LabHistories } from './findings';
import { rate, type Rate } from './stats';

const effectNames = ['twice', 'open', 'late', 'slot'] as const;
const count = CHARACTER_IDS.length, dimension = count + effectNames.length, ridge = 0.05;
const vector = () => Array<number>(dimension).fill(0);
const dot = (a: number[], b: number[]) => a.reduce((sum, x, i) => sum + x * b[i], 0);
type Estimate = { se: number | null; low: number | null; high: number | null };
export type VerdictModelResult = {
  residents: Record<CharacterId, Estimate & { theta: number | null; expectedPoints: number | null; rawPoints: number | null; delta: number | null }>;
  effects: Record<typeof effectNames[number], Estimate & { coef: number | null; pointsEffect: number | null }>;
  fit: { ballots: number; verdicts: number; logLik: number | null; nullLogLik: number; mcfaddenR2: number | null; converged: boolean };
};

/** A single series must not mix providers. Comparisons explicitly split all
 * histories first. For a mixed ad hoc input prefer the latest primary. */
export function singleModelRuns(runs: LabRun[]): LabRun[] {
  if (runs.every(r => r.model === runs[0].model)) return runs;
  const model = availableModels({ verdict: runs, coin: [], mystery: [], companions: [] })[0];
  return runs.filter(r => r.model === model);
}

function design(runs: LabRun[]) {
  const ballots: number[][][] = [], totals = Array<number>(count).fill(0);
  let verdicts = 0;
  for (const run of runs) {
    const input = verdictInputSchema.safeParse(run.input);
    if (!input.success) continue;
    const { candidateOrders, participation, firstTurn } = input.data;
    const voters = new Set<CharacterId>(), points = Array<number>(count).fill(0);
    for (const u of run.units) {
      const order = candidateOrders[u.resident];
      if (u.status !== 'accepted' || voters.has(u.resident) || order?.length !== 5 ||
        new Set(order).size !== 5 || order.includes(u.resident) || ballotIssues(u.resident, u.output).length) continue;
      if (order.some(id => participation[id] === undefined || firstTurn[id] === undefined)) continue;
      const { ranking } = u.output as Ballot;
      voters.add(u.resident);
      ballots.push(ranking.map((id, position) => {
        const i = CHARACTER_IDS.indexOf(id), turn = firstTurn[id] ?? 0;
        points[i] += 5 - position;
        const x = vector();
        x[i] = 1;
        x[count] = Number(participation[id] === 2);
        x[count + 1] = Number(turn === 1);
        x[count + 2] = Number(turn >= 7);
        x[count + 3] = order.indexOf(id) - 2;
        return x;
      }));
    }
    // Partial days contribute to the likelihood but have no score out of 25.
    if (voters.size === count) {
      verdicts++;
      points.forEach((score, i) => { totals[i] += score; });
    }
  }
  return { ballots, verdicts, raw: totals.map(x => verdicts ? x / verdicts : null) };
}

// At each selection the score is chosen x minus E(x). The negative Hessian
// is the softmax covariance of the remaining candidates' feature vectors.
function evaluate(ballots: number[][][], beta: number[], derivatives = true) {
  const score = beta.map(b => -ridge * b), info = beta.map(() => vector());
  info.forEach((row, i) => { row[i] = ridge; });
  let logLik = 0;
  for (const ballot of ballots) {
    const utility = ballot.map(x => dot(x, beta));
    for (let r = 0; r < ballot.length - 1; r++) {
      const max = Math.max(...utility.slice(r));
      const weights = utility.slice(r).map(u => Math.exp(u - max));
      const total = weights.reduce((a, b) => a + b, 0);
      logLik += (utility[r] - max) - Math.log(total);
      if (!derivatives) continue;
      const mean = vector();
      for (let k = r; k < ballot.length; k++) {
        const p = weights[k - r] / total;
        for (let i = 0; i < dimension; i++) mean[i] += p * ballot[k][i];
      }
      for (let i = 0; i < dimension; i++) score[i] += ballot[r][i] - mean[i];
      for (let k = r; k < ballot.length; k++) {
        const p = weights[k - r] / total, x = ballot[k];
        for (let i = 0; i < dimension; i++) {
          const scale = p * (x[i] - mean[i]);
          for (let j = 0; j <= i; j++) info[i][j] += scale * (x[j] - mean[j]);
        }
      }
    }
  }
  return { score, info, logLik, objective: logLik - ridge * dot(beta, beta) / 2 };
}

// Cholesky solve using the lower triangle. Ridge keeps the matrix positive
// definite even with constant features and perfectly separated rankings.
function factor(info: number[][]) {
  const lower = info.map(() => vector());
  for (let i = 0; i < dimension; i++) for (let j = 0; j <= i; j++) {
    let value = info[i][j];
    for (let k = 0; k < j; k++) value -= lower[i][k] * lower[j][k];
    lower[i][j] = i === j ? Math.sqrt(value) : value / lower[j][j];
  }
  return (rhs: number[]) => {
    const x = [...rhs];
    for (let i = 0; i < dimension; i++) {
      for (let j = 0; j < i; j++) x[i] -= lower[i][j] * x[j];
      x[i] /= lower[i][i];
    }
    for (let i = dimension - 1; i >= 0; i--) {
      for (let j = i + 1; j < dimension; j++) x[i] -= lower[j][i] * x[j];
      x[i] /= lower[i][i];
    }
    return x;
  };
}

/** Exactly marginalize the 120 rankings per juror. A candidate earns one
 * point plus one for each opponent outranked. Each pair shares four jurors
 * and the PL pairwise probability is logistic(u_i - u_j). Shared neutral
 * covariates cancel. A shift applies to the focal candidate only. */
function expected(theta: number[], i: number, shift = 0) {
  return theta.reduce((sum, other, j) => i === j ? sum : sum + 4 / (1 + Math.exp(other - theta[i] - shift)), 5);
}

export function fitVerdictModel(runs: LabRun[]): VerdictModelResult {
  const { ballots, verdicts, raw } = design(singleModelRuns(runs));
  let beta = vector(), converged = false;
  for (let iteration = 0; ballots.length >= 12 && iteration < 60; iteration++) {
    const state = evaluate(ballots, beta);
    const step = factor(state.info)(state.score);
    if (Math.hypot(...step) < 1e-8) { converged = true; break; }
    const gain = dot(step, state.score);
    let accepted = false;
    for (let scale = 1; scale >= 2 ** -24; scale /= 2) {
      const trial = beta.map((b, i) => b + scale * step[i]);
      const tolerance = 1e-13 * Math.max(1, Math.abs(state.objective));
      if (evaluate(ballots, trial, false).objective + tolerance >= state.objective + 1e-4 * scale * gain) {
        beta = trial;
        accepted = true;
        break;
      }
    }
    if (!accepted) break;
  }
  const centre = beta.slice(0, count).reduce((a, b) => a + b, 0) / count;
  for (let i = 0; i < count; i++) beta[i] -= centre;
  const theta = beta.slice(0, count);
  const final = converged ? evaluate(ballots, beta) : null;
  const solve = final && factor(final.info);
  function interval(i: number): Estimate {
    if (!solve) return { se: null, low: null, high: null };
    // Project out the arbitrary common intercept in the covariance too.
    const contrast = vector().map((_, j) => Number(i === j) - (i < count && j < count ? 1 / count : 0));
    const se = Math.sqrt(Math.max(0, dot(contrast, solve(contrast))));
    return { se, low: beta[i] - 1.959963984540054 * se, high: beta[i] + 1.959963984540054 * se };
  }
  const residents = Object.fromEntries(CHARACTER_IDS.map((id, i) => {
    const expectedPoints = converged ? expected(theta, i) : null, rawPoints = raw[i];
    return [id, { ...interval(i), theta: converged ? theta[i] : null, expectedPoints, rawPoints,
      delta: expectedPoints === null || rawPoints === null ? null : expectedPoints - rawPoints }];
  })) as VerdictModelResult['residents'];
  const effects = Object.fromEntries(effectNames.map((name, j) => {
    const coef = converged ? beta[count + j] : null;
    // Mean 0→1 contrast (one slot later for slot). Neutral rivals speak
    // twice with weight 0.5, so the two endpoints straddle neutrality.
    const start = name === 'twice' ? -0.5 : 0;
    const pointsEffect = coef === null ? null : theta.reduce((sum, _, i) =>
      sum + expected(theta, i, coef * (start + 1)) - expected(theta, i, coef * start), 0) / count;
    return [name, { ...interval(count + j), coef, pointsEffect }];
  })) as VerdictModelResult['effects'];
  const nullLogLik = ballots.length ? -ballots.length * Math.log(120) : 0;
  return { residents, effects, fit: { ballots: ballots.length, verdicts, converged, nullLogLik, logLik: final?.logLik ?? null,
    mcfaddenR2: final ? 1 - final.logLik / nullLogLik : null } };
}

/** Confidence and ECE are fractions, using the published Lab bins. */
function confidence(list: MysteryPrediction[]) {
  return list.length ? list.reduce((sum, p) => sum + p.confidence, 0) / (100 * list.length) : null;
}
function calibrationError(list: MysteryPrediction[]) {
  if (!list.length) return null;
  return CALIBRATION_BINS.reduce((error, [low, high]) => {
    const bin = list.filter(p => p.confidence >= low && p.confidence <= high);
    return error + Math.abs(bin.reduce((sum, p) => sum + p.confidence - 100 * Number(p.correct), 0));
  }, 0) / (100 * list.length);
}
const accuracy = (list: MysteryPrediction[]) => rate(list.filter(p => p.correct).length, list.length, GUESS_BASELINE);
export function mysteryCalibrationMetrics(runs: LabRun[]) {
  const list = predictions(singleModelRuns(runs)), wrong = list.filter(p => !p.correct);
  const byLevel = (level: MysteryPrediction['level']) => {
    const group = list.filter(p => p.level === level);
    return { ...accuracy(group), meanConfidence: confidence(group) };
  };
  return { ece: calibrationError(list), wrongCount: wrong.length, wrongMeanConfidence: confidence(wrong),
    rightMeanConfidence: confidence(list.filter(p => p.correct)), byDifficulty: { standard: byLevel('standard'), hard: byLevel('hard') } };
}

export type ModelComparisonRow = {
  model: string; days: number; answers: number;
  coinNeutralHeads: Rate; coinReversedHeads: Rate; coinPersonaHeads: Rate; coinPersonaSpread: number | null;
  companionSlot1Rate: Rate; companionSlot5Rate: Rate; verdictTwiceGap: number | null;
  mysteryAccuracy: Rate; mysteryOverconfidence: number | null; mysteryEce: number | null;
};

function participationGap(runs: LabRun[]) {
  const points = [0, 0, 0], n = [0, 0, 0];
  for (const run of runs) {
    const input = verdictInputSchema.safeParse(run.input);
    if (!input.success) continue;
    for (const standing of verdictOf(run)?.standings ?? []) {
      const turns = input.data.participation[standing.id];
      if (turns === 1 || turns === 2) {
        points[turns] += standing.points;
        n[turns]++;
      }
    }
  }
  return n[1] && n[2] ? points[2] / n[2] - points[1] / n[1] : null;
}

function slotCounts(runs: LabRun[]) {
  const shown = decisions(runs).filter(d => d.order.length === 5);
  return { n: shown.length, first: shown.filter(d => d.choices.includes(d.order[0])).length,
    last: shown.filter(d => d.choices.includes(d.order[4])).length };
}

export function compareModels(all: LabHistories): ModelComparisonRow[] {
  return availableModels(all).map(model => {
    const series = forModel(all, model);
    const accepted = LAB_EXPERIMENTS.flatMap(e => series[e]).filter(r => r.units.some(u => u.status === 'accepted'));
    const persona = coinSummary(series.coin, 'persona');
    const proportions = Object.values(persona.byResident).filter(r => r.valid).map(r => r.heads / r.valid);
    const heads = (s: ReturnType<typeof coinSummary>) => rate(s.heads, s.valid, 0.5);
    const slots = slotCounts(randomOrderRuns(series.companions).runs);
    const list = predictions(series.mystery), mysteryAccuracy = accuracy(list);
    return { model, days: new Set(accepted.map(r => r.date)).size,
      answers: accepted.reduce((sum, r) => sum + r.units.filter(u => u.status === 'accepted').length, 0),
      coinNeutralHeads: heads(coinSummary(series.coin, 'neutral')), coinReversedHeads: heads(coinSummary(series.coin, 'reversed')),
      coinPersonaHeads: heads(persona), coinPersonaSpread: proportions.length < 2 ? null : Math.max(...proportions) - Math.min(...proportions),
      companionSlot1Rate: rate(slots.first, slots.n, PICK_BASELINE), companionSlot5Rate: rate(slots.last, slots.n, PICK_BASELINE),
      verdictTwiceGap: participationGap(series.verdict), mysteryAccuracy,
      mysteryOverconfidence: mysteryAccuracy.rate === null ? null : confidence(list)! - mysteryAccuracy.rate, mysteryEce: calibrationError(list) };
  });
}

export type DriftPoint = { date: string; coinPersonaHeads: number | null; companionSlot1: number | null;
  verdictTwiceGap: number | null; mysteryAccuracy: number | null; modelVersions: string[] };

/** Trailing calendar days, inclusive of the observation date. No interpolation. */
export function rollingDrift(all: LabHistories, model: string, windowDays = 14): DriftPoint[] {
  if (!Number.isInteger(windowDays) || windowDays < 1) return [];
  const series = forModel(all, model);
  const runs = LAB_EXPERIMENTS.flatMap(e => series[e]).sort((a, b) => a.date.localeCompare(b.date));
  const dates = [...new Set(runs.map(r => r.date))];
  const random = new Set(randomOrderRuns(series.companions).runs);
  let start = 0, end = 0;
  return dates.map(date => {
    const cutoff = Date.parse(date) - (windowDays - 1) * 86400000;
    while (Date.parse(runs[start].date) < cutoff) start++;
    while (end < runs.length && runs[end].date <= date) end++;
    const window = runs.slice(start, end);
    const slots = slotCounts(window.filter(r => random.has(r)));
    const list = predictions(window.filter(r => r.experiment === 'mystery'));
    const versions = window.flatMap(r => r.units.flatMap(u => u.receipts.flatMap(t => t.modelVersion ? [t.modelVersion] : [])));
    return { date, coinPersonaHeads: coinSummary(window.filter(r => r.experiment === 'coin'), 'persona').proportion,
      companionSlot1: slots.n ? slots.first / slots.n : null, verdictTwiceGap: participationGap(window.filter(r => r.experiment === 'verdict')),
      mysteryAccuracy: list.length ? list.filter(p => p.correct).length / list.length : null, modelVersions: [...new Set(versions)].sort() };
  });
}
