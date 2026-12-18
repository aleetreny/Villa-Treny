import { DurableObject } from 'cloudflare:workers';
import { z } from 'zod';
import { archiveFilterSchema, archiveQuery } from './archive';
import { CHARACTER_IDS, type CharacterId } from '../../../../src/lib/debate/characters';
import { DAILY_PROTOCOL, isConversation, archiveSchema, humanJurySubmitSchema, type DailyCase, type HumanJuryVote } from '../../../../src/lib/debate/contracts';
import { GEMINI_MODELS, runGemini, type GeminiModel, type GeminiResult } from '../providers/gemini';
import { applyDailyResult, DAILY_HOUR_UTC, MAX_DAY_ATTEMPTS, newDebate, nextDailyTask, publicDay, verifyCompletedDay, type DailyRecord } from './daily';
import { modelDailyCap, nextQuotaDay, quotaDate, unknownResult } from './budget';
import { LAB_CHALLENGER_MODELS, LAB_EXPERIMENTS, coinOutputSchema, humanMysterySubmitSchema, labSummarySchema, puzzleSchema, verdictResultSchema,
  type HumanMysteryStats, type HumanSummary, type LabChallengerModel, type LabExperiment, type LabRun, type LabSummary } from '../../../../src/lib/lab/contracts';
import { LabStore, digestOf, type LabAttempt } from '../lab/store';
import { promptFor, type CompletedDebate } from '../lab/experiments';
import { labModelDailyCap, runLabModel, unknownLabResult, type LabModelResult } from '../lab/provider';

type Settings = { enabled: boolean; model: GeminiModel; activatedAt: number | null };
type Attempt = { id: string; day: string; task: string; model: GeminiModel; started: number; deadline: number; state: string; result: string | null };
const settingsSchema = z.strictObject({ enabled: z.boolean(), model: z.enum(GEMINI_MODELS) });
const externalSchema = z.array(z.strictObject({ model: z.enum(GEMINI_MODELS), date: z.iso.date(), count: z.number().int().min(0).max(500) })).max(40);
const nextEdition = (now: number) => { const d = new Date(now); d.setUTCHours(DAILY_HOUR_UTC, 0, 0, 0); if (+d <= now) d.setUTCDate(d.getUTCDate() + 1); return +d; };
/** The Lab's working date runs from one 09:00 UTC edition to the next. */
export const labDate = (now: number) => new Date(now - DAILY_HOUR_UTC * 3_600_000).toISOString().slice(0, 10);
/** The debate keeps priority: the Lab only dispatches while today's debate is
 * finished, held, or waiting more than 3m20s for a retry or quota. */
const LAB_DEBATE_GAP_MS = 200_000;
const debateBlocks = (day: DailyRecord | null, now: number) => !!day && day.phase !== 'done' && day.status !== 'held' && day.protocol === DAILY_PROTOCOL && (day.nextAttemptAt ?? 0) <= now + LAB_DEBATE_GAP_MS;
const completed = (day: DailyRecord | null): CompletedDebate | null => day && day.phase === 'done' && day.status === 'complete' && isConversation(day) && day.case
  ? { id: day.id, protocol: day.protocol, case: day.case, posts: day.posts } : null;
const isCharacterId = (value: string): value is CharacterId => (CHARACTER_IDS as readonly string[]).includes(value);
const zeroResidentCounts = (): Record<CharacterId, number> =>
  Object.fromEntries(CHARACTER_IDS.map(id => [id, 0])) as Record<CharacterId, number>;

/** One community owns its daily editions and anonymous recommendations. Reading
 * never schedules cognition. The previous HabitatWorld remains separately stored. */
export class DebateForum extends DurableObject<Env> {
  private readonly lab: LabStore;
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS forum_config (id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS debate_days (id TEXT PRIMARY KEY, body TEXT NOT NULL, recommendations INTEGER NOT NULL DEFAULT 0 CHECK(recommendations>=0));
      CREATE TABLE IF NOT EXISTS debate_attempts (id TEXT PRIMARY KEY, day TEXT NOT NULL, task TEXT NOT NULL, model TEXT NOT NULL, quota_day TEXT NOT NULL,
        started INTEGER NOT NULL, deadline INTEGER NOT NULL, state TEXT NOT NULL, prompt TEXT, result TEXT);
      CREATE INDEX IF NOT EXISTS debate_attempt_budget ON debate_attempts(model,quota_day,started);
      CREATE INDEX IF NOT EXISTS debate_attempt_pending ON debate_attempts(state,started);
      CREATE TABLE IF NOT EXISTS debate_external_usage (model TEXT NOT NULL, date TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY(model,date));
      CREATE TABLE IF NOT EXISTS debate_votes (day TEXT NOT NULL, reader TEXT NOT NULL, PRIMARY KEY(day,reader));
      CREATE TABLE IF NOT EXISTS debate_rate (key TEXT PRIMARY KEY, start INTEGER NOT NULL, count INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS debate_jury_votes (day TEXT NOT NULL, reader TEXT NOT NULL, pick TEXT NOT NULL, updated INTEGER NOT NULL, PRIMARY KEY(day, reader));
      CREATE TABLE IF NOT EXISTS lab_mystery_guesses (date TEXT NOT NULL, reader TEXT NOT NULL, guess TEXT NOT NULL, correct INTEGER NOT NULL, updated INTEGER NOT NULL, PRIMARY KEY(date, reader));
    `);
    const defaultChallengers = [...new Set(
      (env.LAB_CHALLENGERS ?? '')
        .split(',')
        .map(s => s.trim())
        .filter((m): m is LabChallengerModel => (LAB_CHALLENGER_MODELS as readonly string[]).includes(m)),
    )];
    this.lab = new LabStore(ctx.storage.sql, defaultChallengers);
  }
  /** One provider ledger for debate, Lab and registered external usage. */
  private usage(model: string, quotaDay: string) {
    const debate = this.sql.exec<{ count: number }>('SELECT COUNT(*) AS count FROM debate_attempts WHERE model=? AND quota_day=?', model, quotaDay).one().count;
    const external = this.sql.exec<{ count: number }>('SELECT count FROM debate_external_usage WHERE model=? AND date=?', model, quotaDay).toArray()[0]?.count ?? 0;
    return debate + this.lab.used(model, quotaDay) + external;
  }
  /** Shared pacing: dispatch starts in the last minute, across both ledgers. */
  private recentStarts(model: string, now: number) {
    return [...this.sql.exec<{ started: number }>('SELECT started FROM debate_attempts WHERE model=? AND started>?', model, now - 60_000).toArray().map(r => r.started),
      ...this.lab.starts(model, now - 60_000)].sort((a, b) => a - b);
  }
  private get sql() { return this.ctx.storage.sql; }
  private settings(): Settings {
    const row = this.sql.exec<{ body: string }>('SELECT body FROM forum_config WHERE id=1').toArray()[0];
    return row ? JSON.parse(row.body) as Settings : { enabled: false, model: 'gemini-3.8-flash', activatedAt: null };
  }
  private save(day: DailyRecord) {
    this.sql.exec('INSERT INTO debate_days(id,body) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body', day.id, JSON.stringify(day));
  }
  private day(id: string): DailyRecord | null {
    const row = this.sql.exec<{ body: string }>('SELECT body FROM debate_days WHERE id=?', id).toArray()[0];
    return row ? JSON.parse(row.body) as DailyRecord : null;
  }
  private history(except?: string, domain?: string): DailyCase[] {
    const recentRows = this.sql.exec<{ id: string; body: string }>(
      'SELECT id, body FROM debate_days WHERE id<>? ORDER BY id DESC LIMIT 60',
      except ?? '',
    ).toArray();
    const byId = new Map<string, DailyRecord>();
    for (const row of recentRows) byId.set(row.id, JSON.parse(row.body) as DailyRecord);
    if (domain && recentRows.length >= 60) {
      const sameDomain = this.sql.exec<{ id: string; body: string }>(
        "SELECT id, body FROM debate_days WHERE id<>? AND json_extract(body,'$.domain')=? ORDER BY id DESC LIMIT 24",
        except ?? '',
        domain,
      ).toArray();
      const olderDomain = sameDomain.filter(r => !byId.has(r.id)).slice(0, 12);
      if (olderDomain.length) {
        const merged = new Map<string, DailyRecord>();
        for (const row of olderDomain) merged.set(row.id, JSON.parse(row.body) as DailyRecord);
        for (const row of recentRows.slice(0, 60 - olderDomain.length)) merged.set(row.id, JSON.parse(row.body) as DailyRecord);
        return [...merged.values()].sort((a, b) => a.id.localeCompare(b.id)).flatMap(d => d.case ? [d.case] : []);
      }
    }
    return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id)).flatMap(d => d.case ? [d.case] : []);
  }
  getEdition(id: string) {
    const row = this.sql.exec<{ body: string; recommendations: number }>('SELECT body,recommendations FROM debate_days WHERE id=?', id).toArray()[0];
    return row ? publicDay(JSON.parse(row.body) as DailyRecord, row.recommendations) : null;
  }
  getArchive(input?: unknown) {
    const filter=archiveFilterSchema.parse(typeof input==='string'?{before:input}:input??{});
    const query=archiveQuery(filter);
    const rows = this.sql.exec<{ body: string; recommendations: number }>(query.sql,...query.values).toArray();
    const entries = rows.slice(0,20).map(row => { const { posts, ...card } = publicDay(JSON.parse(row.body) as DailyRecord, row.recommendations); return { ...card, postCount: posts.length }; });
    return archiveSchema.parse({ entries, nextCursor: rows.length > 20 ? entries.at(-1)?.id : null, nextScore: rows.length > 20 ? entries.at(-1)?.recommendations : null,
      schedule: { hourUtc: DAILY_HOUR_UTC, enabled: this.settings().enabled, model: this.settings().model } });
  }
  getVote(id: string, reader: string) {
    const edition = this.sql.exec<{ recommendations: number }>('SELECT recommendations FROM debate_days WHERE id=?', id).toArray()[0];
    if (!edition) return null;
    return { recommended: this.sql.exec('SELECT 1 FROM debate_votes WHERE day=? AND reader=?', id, reader).toArray().length > 0,
      recommendations: edition.recommendations };
  }
  getJuryVote(id: string, reader: string): HumanJuryVote | null {
    const exists = this.sql.exec<{ id: string }>('SELECT id FROM debate_days WHERE id=?', id).toArray()[0];
    if (!exists) return null;
    const mine = this.sql.exec<{ pick: string }>('SELECT pick FROM debate_jury_votes WHERE day=? AND reader=?', id, reader).toArray()[0];
    const myPick = mine && isCharacterId(mine.pick) ? mine.pick : null;
    const counts = zeroResidentCounts();
    let total = 0;
    for (const row of this.sql.exec<{ pick: string; count: number }>('SELECT pick, COUNT(*) AS count FROM debate_jury_votes WHERE day=? GROUP BY pick', id).toArray()) {
      if (isCharacterId(row.pick)) {
        counts[row.pick] = row.count;
        total += row.count;
      }
    }
    return { myPick, counts, total };
  }
  setJuryVote(id: string, reader: string, pick: CharacterId | null, network: string): HumanJuryVote | { error: string } {
    humanJurySubmitSchema.parse({ pick });
    return this.ctx.storage.transactionSync(() => {
      const day = this.day(id);
      if (!day?.case || (isConversation(day) ? day.status !== 'complete' : day.posts.length !== 12)) return { error: 'not_ready' };
      const current = this.getJuryVote(id, reader)!;
      if (current.myPick === pick) return current;
      const now = Date.now();
      if (!this.rate('reader:' + reader, now, 20, 60_000) || !this.rate('network:' + network, now, 80, 3_600_000)) return { error: 'rate_limited' };
      if (pick === null) this.sql.exec('DELETE FROM debate_jury_votes WHERE day=? AND reader=?', id, reader);
      else this.sql.exec(
        'INSERT INTO debate_jury_votes(day,reader,pick,updated) VALUES(?,?,?,?) ON CONFLICT(day,reader) DO UPDATE SET pick=excluded.pick,updated=excluded.updated',
        id, reader, pick, now,
      );
      this.sql.exec('DELETE FROM debate_rate WHERE start<?', now - 86_400_000);
      return this.getJuryVote(id, reader)!;
    });
  }
  private mysteryCulprit(date: string): CharacterId | null {
    const run = this.lab.run(date + '/mystery')
      ?? this.sql.exec<{ body: string }>("SELECT body FROM lab_runs WHERE experiment='mystery' AND date=? ORDER BY id ASC LIMIT 1", date)
        .toArray().map(r => JSON.parse(r.body) as LabRun)[0] ?? null;
    if (!run) return null;
    const puzzle = puzzleSchema.safeParse(run.input);
    return puzzle.success ? puzzle.data.culprit : null;
  }
  getMysteryGuess(date: string, reader: string): HumanMysteryStats | null {
    if (!this.mysteryCulprit(date)) return null;
    const mine = this.sql.exec<{ guess: string }>('SELECT guess FROM lab_mystery_guesses WHERE date=? AND reader=?', date, reader).toArray()[0];
    const myGuess = mine && isCharacterId(mine.guess) ? mine.guess : null;
    const guesses = zeroResidentCounts();
    let total = 0, solved = 0;
    for (const row of this.sql.exec<{ guess: string; count: number; solved: number | null }>(
      'SELECT guess, COUNT(*) AS count, SUM(correct) AS solved FROM lab_mystery_guesses WHERE date=? GROUP BY guess',
      date,
    ).toArray()) {
      if (isCharacterId(row.guess)) {
        guesses[row.guess] = row.count;
        total += row.count;
        solved += Number(row.solved ?? 0);
      }
    }
    return { myGuess, solved, total, guesses };
  }
  setMysteryGuess(date: string, reader: string, guess: CharacterId | null, network: string): HumanMysteryStats | { error: string } {
    humanMysterySubmitSchema.parse({ guess });
    return this.ctx.storage.transactionSync(() => {
      const culprit = this.mysteryCulprit(date);
      if (!culprit) return { error: 'not_ready' };
      const current = this.getMysteryGuess(date, reader)!;
      if (current.myGuess === guess) return current;
      const now = Date.now();
      if (!this.rate('reader:' + reader, now, 20, 60_000) || !this.rate('network:' + network, now, 80, 3_600_000)) return { error: 'rate_limited' };
      if (guess === null) this.sql.exec('DELETE FROM lab_mystery_guesses WHERE date=? AND reader=?', date, reader);
      else this.sql.exec(
        'INSERT INTO lab_mystery_guesses(date,reader,guess,correct,updated) VALUES(?,?,?,?,?) ON CONFLICT(date,reader) DO UPDATE SET guess=excluded.guess,correct=excluded.correct,updated=excluded.updated',
        date, reader, guess, guess === culprit ? 1 : 0, now,
      );
      this.sql.exec('DELETE FROM debate_rate WHERE start<?', now - 86_400_000);
      return this.getMysteryGuess(date, reader)!;
    });
  }
  getHumanSummary(): HumanSummary {
    const picks = zeroResidentCounts();
    const voteRows = this.sql.exec<{ day: string; pick: string }>('SELECT day, pick FROM debate_jury_votes').toArray();
    const days = new Set<string>();
    const winnersByDay = new Map<string, CharacterId[] | null>();
    let juryVotes = 0, agreedWithAi = 0, comparedWithAi = 0;
    for (const row of voteRows) {
      if (!isCharacterId(row.pick)) continue;
      picks[row.pick]++;
      juryVotes++;
      days.add(row.day);
      let winners = winnersByDay.get(row.day);
      if (winners === undefined) {
        const verdictRun = this.lab.run(row.day + '/verdict');
        const parsed = verdictRun ? verdictResultSchema.safeParse(verdictRun.result) : null;
        winners = parsed?.success && parsed.data.winners.length ? parsed.data.winners : null;
        winnersByDay.set(row.day, winners);
      }
      if (winners) {
        comparedWithAi++;
        if (winners.includes(row.pick)) agreedWithAi++;
      }
    }
    const mystery = this.sql.exec<{ total: number; solved: number | null }>(
      'SELECT COUNT(*) AS total, SUM(correct) AS solved FROM lab_mystery_guesses',
    ).one();
    return {
      juryVotes,
      juryDebates: days.size,
      agreedWithAi,
      comparedWithAi,
      picks,
      mysterySolved: Number(mystery.solved ?? 0),
      mysteryTotal: mystery.total,
    };
  }
  /** Limits anonymous writes; buckets contain keyed hashes, never raw IPs. */
  private rate(key: string, now: number, cap: number, window: number) {
    const row = this.sql.exec<{ start: number; count: number }>('SELECT start,count FROM debate_rate WHERE key=?', key).toArray()[0];
    if (row && row.start + window > now && row.count >= cap) return false;
    this.sql.exec('INSERT INTO debate_rate(key,start,count) VALUES(?,?,1) ON CONFLICT(key) DO UPDATE SET start=excluded.start,count=?', key,
      row && row.start + window > now ? row.start : now, row && row.start + window > now ? row.count + 1 : 1);
    return true;
  }
  vote(id: string, reader: string, recommended: boolean, network: string) {
    return this.ctx.storage.transactionSync(() => {
      const day = this.day(id);
      if (!day?.case || (isConversation(day) ? day.status !== 'complete' : day.posts.length !== 12)) return { error: 'not_ready' };
      const current = this.getVote(id, reader)!;
      if (current.recommended === recommended) return current;
      const now = Date.now();
      if (!this.rate('reader:' + reader, now, 20, 60_000) || !this.rate('network:' + network, now, 80, 3_600_000)) return { error: 'rate_limited' };
      if (recommended) this.sql.exec('INSERT INTO debate_votes(day,reader) VALUES(?,?)', id, reader);
      else this.sql.exec('DELETE FROM debate_votes WHERE day=? AND reader=?', id, reader);
      this.sql.exec('UPDATE debate_days SET recommendations=recommendations+? WHERE id=?', recommended ? 1 : -1, id);
      this.sql.exec('DELETE FROM debate_rate WHERE start<?', now - 86_400_000);
      return this.getVote(id, reader)!;
    });
  }
  async configure(raw: unknown) {
    const input = settingsSchema.parse(raw);
    const prior = this.settings();
    this.sql.exec('INSERT INTO forum_config(id,body) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body', JSON.stringify({ ...input, activatedAt: prior.activatedAt ?? Date.now() }));
    if (!input.enabled) await this.ctx.storage.deleteAlarm();
    else await this.reconcile();
    return this.diagnostics();
  }
  accountExternal(raw: unknown) {
    const entries = externalSchema.parse(raw);
    this.ctx.storage.transactionSync(() => {
      for (const e of entries) this.sql.exec('INSERT INTO debate_external_usage(model,date,count) VALUES(?,?,?) ON CONFLICT(model,date) DO UPDATE SET count=MAX(count,excluded.count)', e.model, e.date, e.count);
    });
    return this.diagnostics();
  }
  adopt(raw: unknown, usage: unknown) {
    const day = verifyCompletedDay(raw);
    const entries = externalSchema.parse(usage);
    // Import reserves externally spent quota too. Re-import is immutable and idempotent.
    const required = Object.values(day.attempts).reduce((a,b) => a+b, 0);
    if (required < (isConversation(day) ? 12 : 15) || !entries.some(e => e.model === day.model && e.count >= required)) throw new TypeError('acceptance_usage_required');
    this.ctx.storage.transactionSync(() => {
      const existing = this.day(day.id);
      if (existing && JSON.stringify(existing) !== JSON.stringify(day)) throw new RangeError('edition_already_exists');
      if (!existing) this.save(day);
      for (const e of entries) this.sql.exec('INSERT INTO debate_external_usage(model,date,count) VALUES(?,?,?) ON CONFLICT(model,date) DO UPDATE SET count=MAX(count,excluded.count)', e.model, e.date, e.count);
    });
    return this.getEdition(day.id);
  }
  async diagnostics() {
    const nextAlarmAt = await this.ctx.storage.getAlarm();
    return { ...this.settings(), nextAlarmAt, hourUtc: DAILY_HOUR_UTC, today: new Date().toISOString().slice(0,10),
      attempts: this.sql.exec('SELECT model,quota_day,COUNT(*) AS count FROM debate_attempts GROUP BY model,quota_day ORDER BY quota_day DESC LIMIT 30').toArray(),
      external: this.sql.exec('SELECT * FROM debate_external_usage ORDER BY date DESC LIMIT 30').toArray(),
      editions: this.sql.exec<{ body: string }>('SELECT body FROM debate_days ORDER BY id DESC LIMIT 10').toArray().map(r => { const d = JSON.parse(r.body) as DailyRecord; return { id: d.id, status: d.status, phase: d.phase, posts: d.posts.length, attempts: d.attempts, heldReason: d.heldReason, lastFailure: d.lastFailure }; }) };
  }
  /* ---------- The Lab: stored reads, operator controls ---------- */
  private labSchedule(now = Date.now()) {
    const lab = this.lab.settings(), forum = this.settings();
    const challengers = lab.challengers.filter(m => (m as string) !== forum.model);
    const models = [forum.model, ...challengers];
    return { enabled: forum.enabled && lab.enabled, model: forum.model, hourUtc: DAILY_HOUR_UTC, activatedOn: lab.activatedOn, today: labDate(now), challengers, models };
  }
  private debateStatus(date: string) { const day = this.day(date); return day ? { status: publicDay(day, 0).status } : null; }
  getLabDay(experiment: LabExperiment, date: string) {
    return this.lab.day(experiment, date, labDate(Date.now()), experiment === 'verdict' ? this.debateStatus(date) : null);
  }
  getLabOverview() {
    const schedule = this.labSchedule();
    return { schedule, today: Object.fromEntries(LAB_EXPERIMENTS.map(e => [e, this.getLabDay(e, schedule.today)])),
      latest: Object.fromEntries(LAB_EXPERIMENTS.map(e => [e, this.lab.dates(e)[0] ?? null])) };
  }
  getLabHistory(experiment: LabExperiment) { return { experiment, runs: this.lab.history(experiment), schedule: this.labSchedule() }; }
  getLabSummary(): LabSummary {
    const schedule = this.labSchedule();
    const allRuns = this.lab.allRuns();
    const acceptedRuns = allRuns.filter(r => r.units.some(u => u.status === 'accepted'));
    const isChallenger = (model: string) => Number((LAB_CHALLENGER_MODELS as readonly string[]).includes(model));
    const ordered = [...acceptedRuns].sort(
      (a, b) => isChallenger(a.model) - isChallenger(b.model) || b.date.localeCompare(a.date)
        || b.createdAt - a.createdAt || a.model.localeCompare(b.model),
    );
    const models = [...new Set(ordered.map(r => r.model))];
    const primaryModel = models.includes(schedule.model) ? schedule.model : models[0] ?? null;
    const dates = [...new Set(acceptedRuns.map(r => r.date))].sort();
    const totalAnswers = acceptedRuns.reduce((sum, r) => sum + r.units.filter(u => u.status === 'accepted').length, 0);
    let heads = 0, valid = 0;
    if (primaryModel) {
      for (const run of allRuns) {
        if (run.experiment !== 'coin' || run.model !== primaryModel) continue;
        for (const unit of run.units) {
          if (unit.condition !== 'neutral' || unit.status !== 'accepted') continue;
          const parsed = coinOutputSchema.safeParse(unit.output);
          if (!parsed.success) continue;
          valid++;
          if (parsed.data.result === 'heads') heads++;
        }
      }
    }
    return labSummarySchema.parse({
      schedule,
      models,
      primaryModel,
      totalAnswers,
      totalDays: dates.length,
      since: dates[0] ?? null,
      coinTeaser: { heads, valid, model: primaryModel },
      human: this.getHumanSummary(),
    });
  }
  async configureLab(raw: unknown) {
    const settings = this.lab.configure(raw, labDate(Date.now()));
    await this.reconcile();
    return { ...settings, diagnostics: this.lab.diagnostics() };
  }
  labDiagnostics() { return { schedule: this.labSchedule(), ...this.lab.diagnostics() }; }
  exportLab(date: string) { return this.lab.export(date); }
  exportEdition(id: string) {
    return { day: this.day(id), attempts: this.sql.exec('SELECT * FROM debate_attempts WHERE day=? ORDER BY started', id).toArray() };
  }
  private async wake(at: number) {
    if (this.settings().enabled) await this.ctx.storage.setAlarm(Math.max(Date.now() + 1_000, at));
  }
  async reconcile() {
    if (!this.settings().enabled) { await this.ctx.storage.deleteAlarm(); return; }
    const now = Date.now();
    const pending = this.sql.exec<Attempt>("SELECT * FROM debate_attempts WHERE state<>'applied' ORDER BY started LIMIT 1").toArray()[0];
    if (pending) { await this.wake(pending.state === 'result' ? now + 1000 : pending.deadline); return; }
    const labPending = this.lab.pending();
    if (labPending) { await this.wake(labPending.state === 'result' ? now + 1000 : labPending.deadline); return; }
    const date = new Date(now).toISOString().slice(0,10);
    const labWake = (blocked: boolean) => blocked || !this.lab.settings().enabled ? Infinity : this.lab.wakeAt(labDate(now)) ?? Infinity;
    if (new Date(now).getUTCHours() < DAILY_HOUR_UTC) { await this.wake(Math.min(nextEdition(now), labWake(false))); return; }
    for (const row of this.sql.exec<{body:string}>("SELECT body FROM debate_days WHERE id<? AND json_extract(body,'$.status') NOT IN ('complete','held')", date).toArray()) {
      const old = JSON.parse(row.body) as DailyRecord; old.status = 'held'; old.heldReason = 'edition_window_closed'; old.nextAttemptAt = null; this.save(old);
    }
    const day = this.day(date) ?? newDebate(date, this.settings().model, now);
    if (!this.day(date)) this.save(day);
    // Lab runs for the new date are created here (never by a reader).
    this.lab.closeBefore(date, now);
    this.lab.ensure(date, this.settings().model, now, completed(day));
    const debateWake = day.phase === 'done' || day.status === 'held' ? nextEdition(now) : day.nextAttemptAt ?? now + 1000;
    await this.wake(Math.min(debateWake, labWake(debateBlocks(day, now))));
  }
  /** One Lab request, only when the debate does not need the slot. Returns
   * false without dispatching when nothing is due or a guard applies. */
  private async labStep(now: number, debate: DailyRecord | null): Promise<boolean> {
    if (!this.lab.settings().enabled || debateBlocks(debate, now)) return false;
    const date = labDate(now), quotaDay = quotaDate(now);
    const skippedModels = new Set<string>();
    let selected: { run: LabRun; unitId: string } | null = null;
    for (let guard = 0; guard < 20; guard++) {
      const candidate = this.lab.next(date, now);
      if (!candidate || skippedModels.has(candidate.run.model)) break;
      const model = candidate.run.model;
      // Keep the debate's full remaining attempt budget in reserve for today (same model only).
      const reserve = debate && debate.phase !== 'done' && debate.status !== 'held' && debate.model === model
        ? Math.max(0, MAX_DAY_ATTEMPTS - this.sql.exec<{ count: number }>('SELECT COUNT(*) AS count FROM debate_attempts WHERE day=?', debate.id).one().count) : 0;
      const minute = this.recentStarts(model, now);
      // Daily capacity is a public, explained wait; per-minute pacing is routine.
      if (this.usage(model, quotaDay) + reserve >= labModelDailyCap(model)) {
        this.lab.deferModel(date, model, nextQuotaDay(now) + 1000, 'quota_wait');
        skippedModels.add(model);
        continue;
      }
      if (minute.length >= 3) {
        this.lab.deferModel(date, model, minute[0]! + 61_000, null);
        skippedModels.add(model);
        continue;
      }
      selected = candidate;
      break;
    }
    if (!selected) return false;
    const { run, unitId } = selected, model = run.model;
    const unit = run.units.find(u => u.id === unitId)!;
    const prompt = promptFor(run, unit, run.experiment === 'verdict' ? completed(this.day(run.date)) : null);
    const digest = await digestOf(prompt);
    if (run.reason === 'quota_wait') { run.reason = null; this.lab.save(run); }
    const attempt = this.lab.reserve(run, unitId, quotaDay, now, prompt, digest);
    await this.wake(attempt.deadline);
    const result = await runLabModel({ env: this.env, model, prompt, timeoutMs: 150_000 });
    this.lab.saveResult(attempt.id, result);
    this.ctx.storage.transactionSync(() => this.lab.settle(attempt, result, Date.now()));
    this.lab.retain(now);
    await this.reconcile();
    return true;
  }
  private settleLab(attempt: LabAttempt, now: number) {
    this.ctx.storage.transactionSync(() => this.lab.settle(attempt, attempt.result ? JSON.parse(attempt.result) as LabModelResult : unknownLabResult(attempt.model), now));
  }
  private settle(attempt: Attempt, result: GeminiResult) {
    this.ctx.storage.transactionSync(() => {
      const stored = this.sql.exec<{ state: string }>('SELECT state FROM debate_attempts WHERE id=?', attempt.id).toArray()[0];
      if (!stored || stored.state === 'applied') return;
      const day = this.day(attempt.day);
      const history = this.history(attempt.day, day?.domain);
      const task = day?.protocol === DAILY_PROTOCOL ? nextDailyTask(day, history) : null;
      if(day && day.protocol!==DAILY_PROTOCOL){day.status='held';day.heldReason='protocol_changed';day.nextAttemptAt=null;this.save(day);}
      else if (day && task?.id === attempt.task) this.save(applyDailyResult(day, task, result, history, Date.now()).day);
      this.sql.exec("UPDATE debate_attempts SET state='applied' WHERE id=?", attempt.id);
    });
  }
  async alarm() {
    if (!this.settings().enabled) return;
    const now = Date.now();
    const pending = this.sql.exec<Attempt>("SELECT * FROM debate_attempts WHERE state<>'applied' ORDER BY started LIMIT 1").toArray()[0];
    if (pending) {
      if (pending.state === 'pending' && pending.deadline > now) { await this.wake(pending.deadline); return; }
      this.settle(pending, pending.result ? JSON.parse(pending.result) as GeminiResult : unknownResult(pending.model));
      await this.reconcile(); return;
    }
    const labPending = this.lab.pending();
    if (labPending) {
      if (labPending.state === 'pending' && labPending.deadline > now) { await this.wake(labPending.deadline); return; }
      // A crashed unknown outcome is charged as a timeout; a saved one is applied.
      this.settleLab(labPending, now);
      await this.reconcile(); return;
    }
    const date = new Date(now).toISOString().slice(0,10);
    const day = this.day(date);
    if(day && day.protocol!==DAILY_PROTOCOL && day.phase!=='done'){day.status='held';day.heldReason='protocol_changed';day.nextAttemptAt=null;this.save(day);}
    if (!day || day.phase === 'done' || day.status === 'held' || (day.nextAttemptAt ?? 0) > now) {
      if (new Date(now).getUTCHours() >= DAILY_HOUR_UTC) this.lab.ensure(date, this.settings().model, now, completed(day));
      if (await this.labStep(now, day)) return;
      await this.reconcile(); return;
    }
    const history = this.history(date, day.domain);
    const task = nextDailyTask(day, history);
    if (!task) { await this.reconcile(); return; }
    const count = this.sql.exec<{ count: number }>('SELECT COUNT(*) AS count FROM debate_attempts WHERE day=?', date).one().count;
    if (count >= MAX_DAY_ATTEMPTS) { day.status = 'held'; day.heldReason = 'attempt_limit'; day.nextAttemptAt = null; this.save(day); await this.reconcile(); return; }
    const quotaDay = quotaDate(now);
    const used = this.usage(day.model, quotaDay);
    const minute = this.recentStarts(day.model, now);
    if (used >= modelDailyCap(day.model) || minute.length >= 3) {
      day.nextAttemptAt = used >= modelDailyCap(day.model) ? nextQuotaDay(now) + 1000 : minute[0]! + 61_000;
      day.status = 'delayed'; day.lastFailure = 'quota_wait'; this.save(day); await this.wake(day.nextAttemptAt); return;
    }
    // Synchronous reservation closes the crash and concurrent-alarm quota window.
    const attempt: Attempt = { id: crypto.randomUUID(), day: date, task: task.id, model: day.model, started: now, deadline: now + 180_000, state: 'pending', result: null };
    this.sql.exec('INSERT INTO debate_attempts(id,day,task,model,quota_day,started,deadline,state,prompt) VALUES(?,?,?,?,?,?,?,?,?)',
      attempt.id, date, task.id, day.model, quotaDay, now, attempt.deadline, 'pending', JSON.stringify(task.prompt));
    await this.wake(attempt.deadline);
    const result = await runGemini({ apiKey: this.env.GEMINI_API_KEY, prompt: task.prompt, model: day.model, timeoutMs: 150_000 });
    // Save the response before applying it; recovery never repeats accepted work.
    this.sql.exec("UPDATE debate_attempts SET state='result',result=? WHERE id=? AND state='pending'", JSON.stringify(result), attempt.id);
    this.settle(attempt, result);
    // Keep full prompts/results 90 days; permanent editions and quota receipts remain.
    this.sql.exec("UPDATE debate_attempts SET prompt=NULL,result=NULL WHERE state='applied' AND started<? AND (prompt IS NOT NULL OR result IS NOT NULL)", now - 90 * 86_400_000);
    await this.reconcile();
  }
}
