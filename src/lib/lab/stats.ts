/** Small, deterministic statistics used by every Lab experiment. These are
 * descriptive aids for a handful of model outputs, not proof of a mechanism. */

export type Interval = { low: number; high: number };

/** Wilson score interval for k successes in n trials (95% by default). */
export function wilson(k: number, n: number, z = 1.959963984540054): Interval | null {
  if (!Number.isInteger(k) || !Number.isInteger(n) || n <= 0 || k < 0 || k > n) return null;
  const p = k / n, z2 = z * z, denominator = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denominator;
  const half = (z / denominator) * Math.sqrt(p * (1 - p) / n + z2 / (4 * n * n));
  return { low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}

function logChoose(n: number, k: number): number {
  let total = 0;
  for (let i = 1; i <= k; i++) total += Math.log(n - k + i) - Math.log(i);
  return total;
}
/** Probability of exactly k successes. Log space keeps large n finite. */
export function binomialPmf(k: number, n: number, p: number): number {
  if (k < 0 || k > n) return 0;
  if (p === 0) return k === 0 ? 1 : 0;
  if (p === 1) return k === n ? 1 : 0;
  return Math.exp(logChoose(n, Math.min(k, n - k)) + k * Math.log(p) + (n - k) * Math.log(1 - p));
}
/** Exact two-sided binomial test: the total probability of outcomes no more
 * likely than the observed one under the null proportion p. */
export function binomialTest(k: number, n: number, p = 0.5): number | null {
  if (!Number.isInteger(k) || !Number.isInteger(n) || n <= 0 || k < 0 || k > n || p <= 0 || p >= 1) return null;
  const observed = binomialPmf(k, n, p);
  let total = 0;
  for (let i = 0; i <= n; i++) {
    const value = binomialPmf(i, n, p);
    if (value <= observed * (1 + 1e-7)) total += value;
  }
  return Math.min(1, total);
}

export type Rate = { count: number; opportunities: number; rate: number | null; interval: Interval | null; baseline: number; pValue: number | null };
export function rate(count: number, opportunities: number, baseline: number): Rate {
  return { count, opportunities, rate: opportunities ? count / opportunities : null, interval: wilson(count, opportunities),
    baseline, pValue: binomialTest(count, opportunities, baseline) };
}

/** Plain-language reading of a rate against its baseline. Deliberately
 * cautious: overlap with the baseline is "consistent with chance", and a
 * departure is described as a pattern in this sample, never a cause. */
export function rateReading(value: Rate, minimum = 10): 'too_few' | 'consistent' | 'above' | 'below' {
  if (value.opportunities < minimum || !value.interval) return 'too_few';
  if (value.interval.low > value.baseline) return 'above';
  if (value.interval.high < value.baseline) return 'below';
  return 'consistent';
}

export const percent = (value: number | null | undefined, digits = 0) =>
  value === null || value === undefined || !Number.isFinite(value) ? '—' : (value * 100).toFixed(digits) + '%';

/** One-based midranks. Tied observations share the mean of their positions. */
export function midranks(values: number[]): number[] {
  const order = values.map((_, i) => i).sort((a, b) => values[a]! - values[b]!);
  const ranks = Array<number>(values.length);
  for (let i = 0; i < order.length;) {
    let end = i + 1;
    while (end < order.length && values[order[end]!] === values[order[i]!]) end++;
    const rank = (i + 1 + end) / 2;
    while (i < end) ranks[order[i++]!] = rank;
  }
  return ranks;
}

export function spearman(xs: number[], ys: number[]): number | null {
  if (xs.length < 2 || xs.length !== ys.length || !xs.every(Number.isFinite) || !ys.every(Number.isFinite)) return null;
  const x = midranks(xs), y = midranks(ys), mean = (xs.length + 1) / 2;
  let xx = 0, yy = 0, xy = 0;
  for (let i = 0; i < xs.length; i++) {
    const a = x[i]! - mean, b = y[i]! - mean;
    xx += a * a; yy += b * b; xy += a * b;
  }
  return xx && yy ? Math.max(-1, Math.min(1, xy / Math.sqrt(xx * yy))) : null;
}

// Q(df/2, x). The shape is always an integer or half-integer, so log Γ
// follows directly by recurrence from Γ(1) or Γ(1/2).
function chiSquareTail(df: number, x: number): number {
  if (x === 0) return 1;
  const a = df / 2;
  let logGamma = df % 2 ? Math.log(Math.PI) / 2 : 0;
  for (let t = a - 1; t > 0; t--) logGamma += Math.log(t);
  const logScale = a * Math.log(x) - x - logGamma;
  if (x < a + 1) {
    let term = 1 / a, sum = term;
    for (let i = 1; i <= 10000; i++) {
      term *= x / (a + i);
      sum += term;
      if (term <= sum * Number.EPSILON) break;
    }
    return -Math.expm1(logScale + Math.log(sum));
  }
  // Modified Lentz continued fraction evaluates the small tail directly.
  const guard = (v: number) => Math.abs(v) < 1e-300 ? (v < 0 ? -1e-300 : 1e-300) : v;
  let b = x + 1 - a, c = 1e300, d = 1 / b, fraction = d;
  for (let i = 1; i <= 10000; i++) {
    const numerator = i * (a - i);
    b += 2;
    d = 1 / guard(b + numerator * d);
    c = guard(b + numerator / c);
    const change = c * d;
    fraction *= change;
    if (Math.abs(change - 1) < 1e-15) break;
  }
  return Math.exp(logScale + Math.log(fraction));
}

export function chiSquareHomogeneity(counts: { k: number; n: number }[]): { statistic: number; df: number; pValue: number } | null {
  if (counts.some(({ k, n }) => !Number.isSafeInteger(k) || !Number.isSafeInteger(n) || k < 0 || k > n)) return null;
  const groups = counts.filter(g => g.n > 0), df = groups.length - 1;
  const yes = groups.reduce((sum, g) => sum + g.k, 0);
  const no = groups.reduce((sum, g) => sum + (g.n - g.k), 0);
  if (df < 1 || !yes || !no) return null;
  const statistic = groups.reduce((sum, { k, n }) => {
    const residual = k * no - (n - k) * yes;
    return sum + residual ** 2 / (n * yes * no);
  }, 0);
  return { statistic, df, pValue: chiSquareTail(df, statistic / 2) };
}
