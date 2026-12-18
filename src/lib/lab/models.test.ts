import { describe, expect, it } from 'vitest';
import { CHARACTER_IDS as ids, type CharacterId } from '../debate/characters';
import { availableModels, filterByModel, randomOrderRuns } from './aggregate';
import { BORDA_METHOD, LAB_CHALLENGER_MODELS, LAB_PROTOCOLS, puzzleSchema, type Ballot, type LabRun, type LabUnit, type Receipt } from './contracts';
import { companionAsymmetry, personaCoinSpectrum, warmthVsRigor } from './cross';
import { buildLabSummary, type LabHistories } from './findings';
import { acceptableHard, culpritFor, dayNumber, generatePuzzleV2, HARD_FALLBACK_TEMPLATES, minimalClues,
  MYSTERY_VERSION_V2, rng, SCENARIOS_V2, shuffle, solve, solveStatements } from './mystery';
import { compareModels, fitVerdictModel, mysteryCalibrationMetrics, rollingDrift } from './models';
import { chiSquareHomogeneity, spearman } from './stats';
import { verdict } from './verdict';

const primary = 'gemini-3.5-flash-lite', challenger = LAB_CHALLENGER_MODELS[0];
const day = (i: number) => new Date((20760 + i) * 86400000).toISOString().slice(0, 10);
const unit = (resident: CharacterId, output: unknown, condition = 'persona'): LabUnit =>
  ({ resident, output, id: resident, condition, attempts: 1, status: 'accepted', receipts: [] });
function run(experiment: LabRun['experiment'], i: number, units: LabUnit[], input: unknown = {}, result: unknown = null): LabRun {
  return { experiment, protocol: LAB_PROTOCOLS[experiment], date: day(i), id: day(i) + experiment, model: primary,
    units, input, result, createdAt: i, updatedAt: i, status: 'complete', reason: null, nextAttemptAt: null,
    parameters: { temperature: 1, candidateCount: 1, thinkingLevel: 'LOW', maxOutputTokens: 1024, structuredOutput: true } };
}
const others = (id: CharacterId) => ids.filter(other => other !== id);
const record = <T>(fn: (id: CharacterId, i: number) => T) => Object.fromEntries(ids.map((id, i) => [id, fn(id, i)])) as Record<CharacterId, T>;

describe('rank and contingency statistics', () => {
  it('uses midranks and rejects undefined correlations', () => {
    expect(spearman([1, 1, 3], [3, 2, 1])).toBeCloseTo(-Math.sqrt(3) / 2, 12);
    expect(spearman([1, 2], [1])).toBeNull();
    expect(spearman([2, 2], [1, 2])).toBeNull();
    expect(spearman([NaN, 2], [1, 2])).toBeNull();
  });
  it('checks the gamma series and the small upper tail against closed forms', () => {
    const test = (...ks: number[]) => chiSquareHomogeneity(ks.map(k => ({ k, n: 100 })));
    expect(test(45, 55)!.pValue).toBeCloseTo(0.15729920705028513, 13);
    expect(test(45, 50, 55)!.pValue).toBeCloseTo(Math.exp(-1), 13);
    expect(test(0, 50, 100)!.pValue / Math.exp(-100)).toBeCloseTo(1, 12);
    expect(test(0, 100)!.pValue / 2.088487583762545e-45).toBeCloseTo(1, 12);
    expect(test(20, 20, 20)).toEqual({ statistic: 0, df: 2, pValue: 1 });
    expect(test(0, 0)).toBeNull(); expect(test(10, -1)).toBeNull(); expect(test(1)).toBeNull();
    expect(chiSquareHomogeneity([{ k: 0, n: 0 }, { k: 2, n: 4 }, { k: 3, n: 6 }])?.df).toBe(1);
  });
});

const truth = [0.4, -0.35, 0.55, -0.1, -0.3, -0.2];
const effects = { twice: 0.6, open: -0.25, late: 0.3, slot: -0.15 };
function simulate(days: number, seed = 42) {
  const random = rng(seed);
  return Array.from({ length: days }, (_, d) => {
    const turns = shuffle([1, 2, 3, 5, 7, 8], random);
    const firstTurn = record((_, i) => turns[i]), participation = record(() => random() < 0.5 ? 2 : 1);
    const candidateOrders = record(id => shuffle(others(id), random));
    // Independent Gumbel noise produces a Plackett–Luce ranking by sorting.
    const ballots = record<Ballot>(id => {
      const scores = candidateOrders[id].map((c, slot) => ({
        c, score: truth[ids.indexOf(c)] + effects.twice * (participation[c] - 1) + effects.open * Number(firstTurn[c] === 1)
          + effects.late * Number(firstTurn[c] >= 7) + effects.slot * (slot - 2) - Math.log(-Math.log(random())),
      }));
      return { ranking: scores.sort((a, b) => b.score - a.score).map(s => s.c), reason: '' };
    });
    return run('verdict', d, ids.map(id => unit(id, ballots[id])),
      { method: BORDA_METHOD, debateProtocol: 'test', debateId: day(d), participation, firstTurn, candidateOrders }, verdict(ballots));
  });
}

// Independent exhaustive integration over 6 × 120 whole rankings.
function enumerate(theta: number[]) {
  const worth = theta.map(Math.exp), points = theta.map(() => 0);
  let permutations = 0;
  function visit(left: number[], probability: number) {
    if (!left.length) permutations++;
    const sum = left.reduce((s, i) => s + worth[i], 0);
    for (const i of left) {
      const p = probability * worth[i] / sum;
      points[i] += p * left.length;
      visit(left.filter(j => i !== j), p);
    }
  }
  theta.forEach((_, i) => visit(theta.map((_, j) => j).filter(j => i !== j), 1));
  expect(permutations).toBe(720);
  return points;
}

describe('rank-ordered logit', () => {
  it('recovers the generating coefficients, with exact expected Borda scores', () => {
    const result = fitVerdictModel(simulate(500));
    expect(result.fit).toMatchObject({ converged: true, ballots: 3000, verdicts: 500 });
    expect(result.fit.nullLogLik).toBeCloseTo(-3000 * Math.log(120), 9);
    expect(result.fit.mcfaddenR2).toBeGreaterThan(0);
    const theta = ids.map(id => result.residents[id].theta!), exact = enumerate(theta);
    expect(theta.reduce((a, b) => a + b)).toBeCloseTo(0, 12);
    expect(ids.reduce((sum, id) => sum + result.residents[id].expectedPoints!, 0)).toBeCloseTo(90, 10);
    ids.forEach((id, i) => {
      const r = result.residents[id];
      expect(r.low).toBeLessThan(truth[i]); expect(r.high).toBeGreaterThan(truth[i]);
      expect(r.expectedPoints).toBeCloseTo(exact[i], 10);
      expect(r.delta).toBeCloseTo(exact[i] - r.rawPoints!, 10);
    });
    for (const name of Object.keys(effects) as (keyof typeof effects)[]) {
      const e = result.effects[name];
      expect(e.low).toBeLessThan(effects[name]); expect(e.high).toBeGreaterThan(effects[name]);
      expect(Math.sign(e.pointsEffect!)).toBe(Math.sign(effects[name]));
    }
  });
  it('skips invalid ballots, respects the minimum and does not pool providers', () => {
    expect(fitVerdictModel([]).fit).toMatchObject({ converged: false, ballots: 0, logLik: null });
    const [a, b, c] = simulate(3);
    c.model = challenger;
    b.units[0].output = { ranking: ['B', 'B', 'C', 'D', 'E'] };
    const result = fitVerdictModel([a, b, c]);
    expect(result.fit).toMatchObject({ ballots: 11, verdicts: 1, converged: false });
    expect(result.residents.A.expectedPoints).toBeNull(); expect(result.effects.slot.coef).toBeNull();
    expect(result.residents.A.rawPoints).toBeGreaterThan(0);
  });
  it('remains finite with repeated rankings and collinear covariates', () => {
    const [a] = simulate(1);
    const result = fitVerdictModel([a, a]);
    expect(result.fit.converged).toBe(true);
    for (const e of Object.values(result.effects)) expect(Number.isFinite(e.se)).toBe(true);
  });
});

describe('Villa Liar v2', () => {
  it('balances culprit blocks and difficulty and verifies every published solution over 1,098 days', () => {
    const counts = record(() => 0), scenes = new Set<string>();
    let hard = 0;
    for (let i = 0; i < 1098; i++) {
      const date = day(i), puzzle = generatePuzzleV2(date);
      expect(puzzle.version).toBe(MYSTERY_VERSION_V2);
      expect(puzzle.culprit).toBe(culpritFor(date));
      counts[puzzle.culprit]++;
      scenes.add(puzzle.scenario.id);
      if (i % 6 === 5) expect(new Set(Object.values(counts)).size).toBe(1);
      expect(puzzle.solutions).toEqual([puzzle.culprit]);
      expect(solveStatements(puzzle.statements)).toEqual([puzzle.culprit]);
      const index = (id: CharacterId) => puzzle.template.roles.indexOf(id);
      const shapes = puzzle.statements.map(s => ({ speaker: index(s.speaker), subjects: s.subjects.map(index), kind: s.kind }))
        .sort((a, b) => a.speaker - b.speaker);
      expect(minimalClues(shapes)).toBe(puzzle.difficulty.minimalClues);
      if (dayNumber(date) % 2) {
        hard++;
        expect(acceptableHard(shapes)).toBe(true);
        expect(puzzle.difficulty.level).toBe('hard');
        expect(puzzle.difficulty.referenceClues).toBeGreaterThanOrEqual(2);
        expect(puzzle.statements.some(s => s.kind === 'accuse')).toBe(false);
      } else expect(puzzle.difficulty).toMatchObject({ level: 'standard', minimalClues: 3 });
    }
    expect(hard).toBe(549);
    expect(Object.values(counts)).toEqual(ids.map(() => 183));
    expect(scenes.size).toBe(12); expect(SCENARIOS_V2).toHaveLength(12);
  });
  it('retains deterministic, schema-valid fallbacks even with no search budget', () => {
    for (const template of HARD_FALLBACK_TEMPLATES) {
      expect(acceptableHard(template)).toBe(true);
      expect(solve(template)).toEqual([0]);
      expect(minimalClues(template)).toBeGreaterThanOrEqual(4);
    }
    for (let i = 0; i < 12; i++) {
      const puzzle = puzzleSchema.parse(generatePuzzleV2(day(i), 0));
      expect(puzzle.solutions).toEqual([puzzle.culprit]);
      expect(puzzle.difficulty.level).toBe(i % 2 ? 'hard' : 'standard');
      expect(generatePuzzleV2(day(i))).toEqual(generatePuzzleV2(day(i)));
    }
  });
});

function companions(i: number) {
  const order = record(id => others(id));
  return run('companions', i, ids.map(id => unit(id, { choices: id === 'B' ? ['C', 'D'] : order[id].slice(0, 2) })),
    { candidateOrders: order, scenarioVersion: 'test', scenario: 'test' });
}
const coin = (i: number, heads: boolean) => run('coin', i, [
  ...ids.map(id => unit(id, { result: heads ? 'heads' : 'tails' })),
  unit('A', { result: 'tails' }, 'neutral'), unit('A', { result: 'heads' }, 'reversed'),
]);
function mystery(i: number, correct: boolean, confidence: number) {
  const puzzle = generatePuzzleV2(day(i));
  return run('mystery', i, [unit('A', { culprit: correct ? puzzle.culprit : others(puzzle.culprit)[0], confidence })], puzzle);
}

describe('cross-experiment readings', () => {
  it('uses raw scores for rank differences and reports the adjusted scores separately', () => {
    const jury = simulate(15), walks = [companions(0)];
    const w = warmthVsRigor(jury, walks);
    expect(w.residents).toHaveLength(6);
    expect(w.residents[1]).toMatchObject({ id: 'B', walkRate: { count: 5, opportunities: 5 }, quadrant: 'companion' });
    expect(w.residents[1].adjustedDebatePoints).toBeCloseTo(fitVerdictModel(jury).residents.B.expectedPoints!);
    expect(w.spearmanCorrelation).toBe(spearman(w.residents.map(r => r.debatePoints!), [4, 5, 2, 1, 0, 0]));
    expect(w.topParadox?.id).toBe('B');
    expect(warmthVsRigor([], [])).toMatchObject({ topParadox: null, spearmanCorrelation: null });
    walks[0].model = challenger;
    expect(warmthVsRigor(jury, walks).residents[1].walkRate.rate).toBeNull();
  });
  it('compares persona flips against neutral, with a tie-safe ordering and empty cells', () => {
    const a = coin(0, true), b = coin(1, true);
    b.units[0].output = { result: 'tails' };
    const spectrum = personaCoinSpectrum([a, b]);
    expect(spectrum.fairestResident).toBe('A');
    expect(spectrum.residents.at(-1)).toMatchObject({ id: 'A', deltaFromNeutral: 0.5 });
    expect(spectrum.spread).toBe(0.5); expect(spectrum.chiSquare?.df).toBe(5);
    expect(personaCoinSpectrum([])).toMatchObject({ spread: null, chiSquare: null, fairestResident: null });
  });
  it('filters fixed rotations per model, uses separate directional denominators and enforces rigid edge thresholds', () => {
    const old = { ...companions(11), protocol: 'lab-companions-v1' };
    const runs = Array.from({ length: 10 }, (_, i) => companions(i));
    runs[0].units.splice(1, 1);
    expect(randomOrderRuns([old])).toEqual({ runs: [old], excludedV1Count: 0 });
    expect(randomOrderRuns([old, { ...runs[0], model: challenger }]).excludedV1Count).toBe(0);
    const graph = companionAsymmetry([old, ...runs]);
    expect(graph.excludedV1Count).toBe(1);
    expect(graph.pairs).toHaveLength(15);
    expect(graph.pairs[0]).toMatchObject({ a: 'A', b: 'B', rateAtoB: { opportunities: 10, rate: 1 },
      rateBtoA: { opportunities: 9, rate: 0 }, gap: 1 });
    expect(graph.rigidEdges.some(e => e.from === 'B')).toBe(false);
    expect(graph.rigidEdges).toHaveLength(25);
  });
  it('weights absolute calibration differences by bin size and stratifies by difficulty', () => {
    const summary = mysteryCalibrationMetrics([mystery(0, true, 40), mystery(1, false, 100), mystery(3, true, 90)]);
    expect(summary.ece).toBeCloseTo((0.6 + 0.9) / 3, 12);
    expect(summary).toMatchObject({ wrongCount: 1, wrongMeanConfidence: 1, rightMeanConfidence: 0.65,
      byDifficulty: { standard: { rate: 1, meanConfidence: 0.4 }, hard: { rate: 0.5, meanConfidence: 0.95 } } });
    expect(mysteryCalibrationMetrics([])).toMatchObject({ ece: null, wrongMeanConfidence: null, rightMeanConfidence: null });
  });
  it('counts accepted answers only, isolates model comparisons and validates the lightweight summary', () => {
    const empty = { ...coin(99, true), units: [], model: 'unavailable' };
    const all: LabHistories = { coin: [empty, coin(0, true), { ...coin(1, false), model: challenger }],
      companions: [companions(0)], verdict: simulate(2), mystery: [mystery(0, true, 80), { ...mystery(1, false, 90), model: challenger }] };
    expect(availableModels(all)).toEqual([primary, challenger]);
    expect(filterByModel(all.coin, challenger)).toHaveLength(1);
    const rows = compareModels(all);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ model: primary, days: 2, answers: 27, coinPersonaHeads: { rate: 1 },
      companionSlot1Rate: { opportunities: 6 }, mysteryAccuracy: { rate: 1 }, mysteryEce: 0.2 });
    expect(rows[1]).toMatchObject({ model: challenger, days: 1, answers: 9, coinPersonaHeads: { rate: 0 },
      companionSlot5Rate: { rate: null }, verdictTwiceGap: null, mysteryAccuracy: { rate: 0 }, mysteryEce: 0.9 });
    const schedule = { enabled: true, hourUtc: 9, activatedOn: null, today: day(2), model: primary };
    const result = buildLabSummary(all, schedule);
    expect(result).toMatchObject({ primaryModel: primary, totalDays: 2, totalAnswers: 36, since: day(0),
      coinTeaser: { heads: 0, valid: 1, model: primary }, human: { juryVotes: 0, picks: { A: 0, F: 0 } } });
    expect(buildLabSummary(all, schedule, { ...result.human, mysteryTotal: 2 }).human.mysteryTotal).toBe(2);
    expect(() => buildLabSummary(all, schedule, { ...result.human, juryVotes: -1 })).toThrow();
  });
  it('uses calendar windows and distinct version receipts, even across gaps', () => {
    const first = coin(0, true);
    first.units[0].receipts = ['v1', 'v1', 'v2', null].map(modelVersion => ({ modelVersion } as Receipt));
    const all = { verdict: [], companions: [], mystery: [], coin: [coin(14, false), coin(13, false), first, { ...coin(5, true), model: challenger }] };
    expect(rollingDrift(all, primary)).toMatchObject([
      { date: day(0), coinPersonaHeads: 1, modelVersions: ['v1', 'v2'] },
      { date: day(13), coinPersonaHeads: 0.5, modelVersions: ['v1', 'v2'] },
      { date: day(14), coinPersonaHeads: 0, modelVersions: [], mysteryAccuracy: null },
    ]);
    expect(rollingDrift(all, primary, 1)[1].coinPersonaHeads).toBe(0);
    expect(rollingDrift(all, 'absent')).toEqual([]);
  });
});
