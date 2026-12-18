import { CHARACTER_IDS, type CharacterId } from '../debate/characters';
import { coinSummary, companionSummary, PICK_BASELINE, randomOrderRuns, verdictSummary } from './aggregate';
import type { LabRun } from './contracts';
import { fitVerdictModel, singleModelRuns } from './models';
import { chiSquareHomogeneity, midranks, rate, spearman, type Rate } from './stats';

type Quadrant = 'debater' | 'companion' | 'both' | 'quiet';

/** Compare raw performance against the equal-chance baselines of 15 points
 * and 40% of invitations. Rank only residents observed in both experiments. */
export function warmthVsRigor(verdictRuns: LabRun[], companionRuns: LabRun[]) {
  const runs = singleModelRuns([...verdictRuns, ...companionRuns]);
  const verdicts = runs.filter(r => r.experiment === 'verdict');
  const debate = verdictSummary(verdicts), fit = fitVerdictModel(verdicts);
  const walks = companionSummary(runs.filter(r => r.experiment === 'companions'));
  const residents = CHARACTER_IDS.map(id => {
    const debatePoints = debate.averagePoints[id], walkRate = walks.selected[id];
    const high = debatePoints !== null && debatePoints > 15, popular = walkRate.rate !== null && walkRate.rate > PICK_BASELINE;
    const quadrant: Quadrant = high ? (popular ? 'both' : 'debater') : (popular ? 'companion' : 'quiet');
    return { id, debatePoints, adjustedDebatePoints: fit.residents[id].expectedPoints, walkRate,
      walkAdjustedRatio: walks.adjusted[id].ratio, quadrant };
  });
  const paired = residents.filter(r => r.debatePoints !== null && r.walkRate.rate !== null);
  const points = paired.map(r => r.debatePoints!), invitations = paired.map(r => r.walkRate.rate!);
  const x = midranks(points), y = midranks(invitations);
  let largest = 0, topParadox: typeof residents[number] | null = null;
  for (const [i, r] of paired.entries()) {
    const gap = Math.abs(x[i] - y[i]);
    if (gap > largest) { largest = gap; topParadox = r; }
  }
  return { residents, spearmanCorrelation: spearman(points, invitations), topParadox };
}

export function personaCoinSpectrum(coinRuns: LabRun[]) {
  const runs = singleModelRuns(coinRuns);
  const { byResident } = coinSummary(runs, 'persona'), neutral = coinSummary(runs, 'neutral').proportion;
  const residents = CHARACTER_IDS.map(id => {
    const { heads, valid } = byResident[id];
    return { id, heads: rate(heads, valid, 0.5), deltaFromNeutral: valid && neutral !== null ? heads / valid - neutral : null };
  }).sort((a, b) => (b.heads.rate ?? -1) - (a.heads.rate ?? -1));
  const observed = residents.filter(r => r.heads.rate !== null);
  const chiSquare = chiSquareHomogeneity(observed.map(({ heads }) => ({ k: heads.count, n: heads.opportunities })));
  const spread = observed.length >= 2 ? observed[0].heads.rate! - observed[observed.length - 1].heads.rate! : null;
  const distance = (r: typeof residents[number]) => Math.abs(2 * r.heads.count - r.heads.opportunities) / r.heads.opportunities;
  const fairestResident = observed.sort((a, b) => distance(a) - distance(b) || a.id.localeCompare(b.id))[0]?.id ?? null;
  return { residents, chiSquare, spread, fairestResident };
}

export function companionAsymmetry(companionRuns: LabRun[]) {
  const { runs, excludedV1Count } = randomOrderRuns(singleModelRuns(companionRuns));
  const { matrix, decisionsBy } = companionSummary(runs);
  const rigidEdges: { from: CharacterId; to: CharacterId; rate: Rate }[] = [];
  const directed = (from: CharacterId, to: CharacterId) => {
    const value = rate(matrix[from][to], decisionsBy[from], PICK_BASELINE);
    if (value.opportunities >= 10 && value.rate !== null && (value.rate >= 0.95 || value.rate <= 0.05)) {
      rigidEdges.push({ from, to, rate: value });
    }
    return value;
  };
  const pairs = CHARACTER_IDS.flatMap((a, i) => CHARACTER_IDS.slice(i + 1).map(b => {
    const rateAtoB = directed(a, b), rateBtoA = directed(b, a);
    const gap = rateAtoB.rate === null || rateBtoA.rate === null ? null : Math.abs(rateAtoB.rate - rateBtoA.rate);
    return { a, b, rateAtoB, rateBtoA, gap };
  })).sort((x, y) => (y.gap ?? -1) - (x.gap ?? -1));
  return { pairs, rigidEdges, excludedV1Count };
}
