import { CHARACTER_IDS, type CharacterId } from '../../../../src/lib/debate/characters';
import { CONVERSATION_TURNS, type DailyCase, type DailyPost } from '../../../../src/lib/debate/contracts';
import { BORDA_METHOD, LAB_PROTOCOLS, ballotIssues, coinOutputSchema, companionInputSchema, companionIssues, mysteryAcceptedSchema, acceptedOutput, puzzleSchema, verdictInputSchema,
  type Ballot, type LabExperiment, type LabRun, type LabUnit, type Receipt, type RunStatus } from '../../../../src/lib/lab/contracts';
import { dayNumber, generatePuzzleV2, rng, seedOf, shuffle, solveStatements } from '../../../../src/lib/lab/mystery';
import { verdict } from '../../../../src/lib/lab/verdict';
import { ballotsOf } from '../../../../src/lib/lab/aggregate';
import type { GeminiPrompt } from '../providers/gemini';
import type { LabModelResult } from './provider';
import { COIN_INSTRUCTION, COIN_INSTRUCTION_REVERSED, COMPANION_SCENARIO, COMPANION_SCENARIO_VERSION, THINKING, coinPrompt, companionPrompt, maxOutput, mysteryPrompt, verdictPrompt } from './prompts';

export const UNIT_ATTEMPT_CAP = 3;
export const TRANSIENT_ATTEMPT_CAP = 5;
export const TRANSIENT_BACKOFF_MS = [120_000, 480_000, 1_500_000, 3_600_000] as const;
/** Independent per-run budgets; each counts every charged attempt. */
export const RUN_ATTEMPT_CAP: Record<LabExperiment, number> = { verdict: 18, coin: 36, companions: 18, mystery: 18 };
/** Codes where the model returned content that is not a valid answer. */
const CONTENT_CODES = ['invalid_json', 'truncated', 'blocked'];
const FATAL_CODES = ['authentication', 'missing_key', 'unexpected_model', 'invalid_request'];

const MODEL_SLUGS: Record<string, string> = {
  'gemini-3.5-flash-lite': 'gemini-3.5-lite',
  'gemini-3.8-flash': 'gemini-3.8-flash',
  '@cf/qwen/qwen3-30b-a3b-fp8': 'qwen3-30b',
  'openai/gpt-oss-20b': 'gpt-oss-20b',
};

export function modelSlug(model: string): string {
  if (MODEL_SLUGS[model]) return MODEL_SLUGS[model];
  const tail = model.split('/').pop() ?? model;
  return tail.toLowerCase().replace(/[^a-z0-9.-]+/g, '-').replace(/^-|-$/g, '') || 'model';
}

function thinkingFor(model: string, experiment: LabExperiment): string {
  if (model === '@cf/qwen/qwen3-30b-a3b-fp8') return 'NONE';
  if (model === 'openai/gpt-oss-20b') return 'LOW';
  return THINKING[experiment];
}

/** v1 (until 19 October 2026): a rotation of one fixed sequence. It balanced
 * slots over five days but always kept the same residents next to each other. */
export function rotatedCandidates(date: string, chooser: CharacterId): CharacterId[] {
  const others = CHARACTER_IDS.filter(id => id !== chooser);
  const offset = ((dayNumber(date) + CHARACTER_IDS.indexOf(chooser)) % 5 + 5) % 5;
  return [...others.slice(offset), ...others.slice(0, offset)];
}
/** v2: an independent seeded random order for each chooser, day and
 * experiment, so slots and neighbours are balanced in expectation. Stored with
 * the run; randomness only decides presentation, never an answer. */
export function randomCandidates(date: string, chooser: CharacterId, experiment: 'verdict' | 'companions'): CharacterId[] {
  return shuffle(CHARACTER_IDS.filter(id => id !== chooser), rng(seedOf(`${experiment}-order:${date}:${chooser}`)));
}
const unit = (id: string, resident: CharacterId, condition: string): LabUnit => ({ id, resident, condition, status: 'pending', attempts: 0, output: null, receipts: [] });
function base(experiment: LabExperiment, date: string, model: string, now: number, input: unknown, units: LabUnit[], runId?: string): LabRun {
  return { id: runId ?? date + '/' + experiment, experiment, date, protocol: LAB_PROTOCOLS[experiment], model,
    parameters: { temperature: 1, candidateCount: 1, thinkingLevel: thinkingFor(model, experiment), maxOutputTokens: maxOutput(model), structuredOutput: true },
    status: 'running', reason: null, createdAt: now, updatedAt: now, nextAttemptAt: now, input, units, result: null };
}

export function newCoinRun(date: string, model: string, now: number, runId?: string): LabRun {
  // Randomness only decides which portrait displays each neutral answer.
  const portraits = shuffle(CHARACTER_IDS, rng(seedOf('coin-portraits:' + date)));
  const reversedPortraits = shuffle(CHARACTER_IDS, rng(seedOf('coin-reversed-portraits:' + date)));
  // Interleaved so that no condition is systematically asked first.
  const units = CHARACTER_IDS.flatMap((id, i) => [unit('neutral-' + (i + 1), portraits[i]!, 'neutral'), unit('reversed-' + (i + 1), reversedPortraits[i]!, 'reversed'), unit('persona-' + id, id, 'persona')]);
  return base('coin', date, model, now, { promptVersion: LAB_PROTOCOLS.coin + ':' + COIN_INSTRUCTION + ' | ' + COIN_INSTRUCTION_REVERSED, conditions: ['neutral', 'reversed', 'persona'],
    portraits: Object.fromEntries([...portraits.map((id, i) => ['neutral-' + (i + 1), id]), ...reversedPortraits.map((id, i) => ['reversed-' + (i + 1), id])]) }, units, runId);
}
export function newCompanionRun(date: string, model: string, now: number, runId?: string): LabRun {
  return base('companions', date, model, now, { scenarioVersion: COMPANION_SCENARIO_VERSION, scenario: COMPANION_SCENARIO,
    candidateOrders: Object.fromEntries(CHARACTER_IDS.map(id => [id, randomCandidates(date, id, 'companions')])) }, CHARACTER_IDS.map(id => unit(id, id, 'persona')), runId);
}
export function newMysteryRun(date: string, model: string, now: number, runId?: string): LabRun {
  const puzzle = generatePuzzleV2(date);
  // Never publish a puzzle whose independent check is not a single culprit.
  if (solveStatements(puzzle.statements).join() !== puzzle.culprit) throw new Error('invalid_puzzle');
  return base('mystery', date, model, now, puzzle, CHARACTER_IDS.map(id => unit(id, id, 'persona')), runId);
}
export type CompletedDebate = { id: string; protocol: string; case: DailyCase; posts: DailyPost[] };
export function newVerdictRun(debate: CompletedDebate, model: string, now: number, runId?: string): LabRun {
  if (debate.posts.length !== CONVERSATION_TURNS) throw new Error('incomplete_debate');
  return base('verdict', debate.id, model, now, { debateId: debate.id, debateProtocol: debate.protocol, method: BORDA_METHOD,
    participation: Object.fromEntries(CHARACTER_IDS.map(id => [id, debate.posts.filter(p => p.author === id).length])),
    firstTurn: Object.fromEntries(CHARACTER_IDS.map(id => { const i = debate.posts.findIndex(p => p.author === id); return [id, i < 0 ? null : i + 1]; })),
    candidateOrders: Object.fromEntries(CHARACTER_IDS.map(id => [id, randomCandidates(debate.id, id, 'verdict')])) }, CHARACTER_IDS.map(id => unit(id, id, 'persona')), runId);
}

export function promptFor(run: LabRun, u: LabUnit, debate?: CompletedDebate | null): GeminiPrompt {
  const model = run.model;
  if (run.experiment === 'coin') return coinPrompt(u.condition as 'neutral' | 'reversed' | 'persona', u.resident, model);
  if (run.experiment === 'companions') return companionPrompt(u.resident, companionInputSchema.parse(run.input).candidateOrders[u.resident]!, model);
  if (run.experiment === 'mystery') return mysteryPrompt(puzzleSchema.parse(run.input), u.resident, model);
  if (!debate?.case) throw new Error('missing_debate');
  return verdictPrompt(debate.case, debate.posts, u.resident, verdictInputSchema.parse(run.input).candidateOrders[u.resident]!, model);
}
export function validate(run: LabRun, u: LabUnit, payload: unknown): string[] {
  if (run.experiment === 'verdict') return ballotIssues(u.resident, payload);
  if (run.experiment === 'companions') return companionIssues(u.resident, payload);
  if (run.experiment === 'coin') return coinOutputSchema.safeParse(payload).success ? [] : ['coin_schema'];
  return mysteryAcceptedSchema.safeParse(payload).success ? [] : ['mystery_schema'];
}
/** Coin answers are observations: an invalid answer is recorded, never retried
 * or replaced. Other experiments may retry invalid structure within budget. */
const retriesInvalid = (experiment: LabExperiment) => experiment !== 'coin';

function finish(run: LabRun, reason: string | null) {
  const accepted = run.units.filter(u => u.status === 'accepted').length;
  const status: RunStatus = run.units.some(u => u.status === 'pending') ? 'running'
    : accepted === run.units.length ? 'complete' : accepted ? 'partial' : 'unavailable';
  run.status = status;
  if (status !== 'running') {
    run.nextAttemptAt = null;
    // A transient capacity wait never becomes a finished run's explanation.
    run.reason = reason ?? (run.reason === 'quota_wait' ? null : run.reason);
    if (run.experiment === 'verdict') run.result = verdict(ballotsOf(run) as Partial<Record<CharacterId, Ballot>>);
  }
}

/** Pure state transition for one charged attempt. Stale replays (a unit that
 * is no longer pending, or an attempt already recorded) change nothing. */
export function applyLabResult(before: LabRun, unitId: string, attemptId: string, startedAt: number, digest: string, result: LabModelResult, now: number): LabRun {
  const run = structuredClone(before);
  const u = run.units.find(x => x.id === unitId);
  if (!u || u.status !== 'pending' || run.status !== 'running' || u.receipts.some(r => r.id === attemptId)) return before;
  const issues = result.ok ? validate(run, u, result.payload) : [result.code];
  u.attempts++;
  const receipt: Receipt = { attempt: u.attempts, id: attemptId, startedAt, finishedAt: now, code: result.code, issues, modelVersion: result.modelVersion, responseId: result.responseId,
    usage: { inputTokens: result.usage.inputTokens, outputTokens: result.usage.outputTokens, thinkingTokens: result.usage.thinkingTokens, totalTokens: result.usage.totalTokens },
    latencyMs: result.latencyMs, promptDigest: digest, raw: result.text ? result.text.slice(0, 4000) : null };
  u.receipts.push(receipt);
  run.updatedAt = now;
  let reason: string | null = null;
  if (run.reason === 'quota_wait') run.reason = null;
  if (!issues.length) { u.status = 'accepted'; u.output = acceptedOutput(run.experiment, u.resident, result.payload) as LabUnit['output']; run.nextAttemptAt = now + 1_000; }
  else if (result.ok || CONTENT_CODES.includes(result.code)) {
    // The model answered, but not validly.
    const contentAttempts = u.receipts.filter(r => r.code === 'ok' || CONTENT_CODES.includes(r.code)).length;
    if (!retriesInvalid(run.experiment) || contentAttempts >= UNIT_ATTEMPT_CAP) u.status = 'invalid';
    run.nextAttemptAt = now + 30_000;
  } else if (FATAL_CODES.includes(result.code)) {
    for (const x of run.units) if (x.status === 'pending') x.status = 'failed';
    reason = result.code;
  } else {
    const transientAttempts = u.receipts.filter(r => r.code !== 'ok' && !CONTENT_CODES.includes(r.code) && !FATAL_CODES.includes(r.code)).length;
    if (transientAttempts >= TRANSIENT_ATTEMPT_CAP) u.status = 'failed';
    const backoff = TRANSIENT_BACKOFF_MS[Math.min(Math.max(0, transientAttempts - 1), TRANSIENT_BACKOFF_MS.length - 1)]!;
    run.nextAttemptAt = now + Math.max(result.retryAfterMs ?? (result.code === 'rate_limited' ? 3_600_000 : backoff), 30_000);
  }
  const spent = run.units.reduce((n, x) => n + x.attempts, 0);
  if (spent >= RUN_ATTEMPT_CAP[run.experiment] && run.units.some(x => x.status === 'pending')) {
    for (const x of run.units) if (x.status === 'pending') x.status = 'failed';
    reason = 'attempt_limit';
  }
  finish(run, reason);
  return run;
}
/** A date's window has passed: keep every valid observation, mark the rest. */
export function closeRun(before: LabRun, reason: string, now: number): LabRun {
  if (before.status !== 'running') return before;
  const run = structuredClone(before);
  for (const u of run.units) if (u.status === 'pending') u.status = 'failed';
  run.updatedAt = now;
  finish(run, reason);
  return run;
}
export const nextUnit = (run: LabRun) => run.status === 'running' ? run.units.find(u => u.status === 'pending') ?? null : null;
