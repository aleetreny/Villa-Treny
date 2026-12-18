# The Lab

Four small daily experiments on how one language model chooses, judges and reasons when it speaks as six fictional residents. They are observations, not demonstrations: each experiment states its unit of observation and, where meaningful, the baseline that chance alone would produce. Departures from a baseline are patterns in a sample; they do not establish a cause.

| Route | Experiment | Unit of observation | Baseline |
| --- | --- | --- | --- |
| `/lab` | Overview | — | — |
| `/lab/verdict`, and the end of every debate | The Verdict | one juror's complete ranking of the other five | uniform ballots: 3 points per juror–candidate cell |
| `/lab/coin` | The Coin | one model answer, `heads` or `tails` | 50% heads |
| `/lab/companions` | The Two Who Come | one resident's choice of two companions | 40% per eligible resident, 10% per pair, 16% mutual |
| `/lab/mystery` | The Villa Liar | one resident's accusation, explanation and confidence | 1 in 6 by guessing |

Every page accepts `?date=YYYY-MM-DD`. Pages read stored results only.

## Protocols

Protocol strings are stored with every run. Current protocols are `lab-verdict-v2`, `lab-coin-v2`, `lab-companions-v2` and `lab-mystery-v2` (18–19 October 2026 used `v1` throughout; `lab-mystery-v1` ran through 18 December 2026). The puzzle generator `villa-liar-v2` alternates balanced standard (3-clue) and hard (4–5-clue) deductive puzzles across twelve Villa scenarios while keeping the exact six-day culprit rotation; `villa-liar-v1` remains intact for stored history. A wording change requires a new protocol so stored results remain comparable. Aggregations are strictly stratified by model (never pooled across models) and computed deterministically by `src/lib/lab/aggregate.ts`, `src/lib/lab/models.ts`, and `src/lib/lab/cross.ts`.

**The Verdict.** Created only when the current date's v6 debate is complete. Each resident receives its own profile, the case and all nine attributed contributions, and the five candidates in a seeded random order that is stored with the ballot. Structured output allows only the five other IDs; the server independently rejects self-votes, duplicates and incomplete rankings, retrying within budget. A winner is computed only from six valid ballots, using Borda points (5–1). Ties are resolved by first places, head-to-head among neutral voters (recomputed within any smaller tied group), then second- to fifth-place counts; a remaining tie is reported as joint winners. Participation count and first turn are stored as confounders. Each day shows the average points of residents who spoke twice versus once; over time the page also shows average points by display slot (uniform: 3) and each resident's points against what display slot alone predicts. Historical debates are never backfilled: they show “No jury recorded”. A held debate shows “unavailable”; an unfinished one “pending”.

**The Coin.** Eighteen requests per day: six **neutral** requests that are byte-identical (same system text, instruction, schema, model and settings; no persona or context; heads listed first), six **reversed** requests identical to the neutral ones except that tails is listed first in the instruction and in the allowed answers, and six **persona** requests that add one resident's profile before the same instruction. Conditions are stored and displayed separately, never pooled. No random-number generator decides or replaces an answer; seeded randomness only assigns neutral answers to portraits. Invalid content (`invalid_json`, `truncated`, `blocked` or a schema mismatch) is recorded as invalid and **not retried**, because retrying would select which answers are observed; transport failures with no content are retried. The page shows Wilson 95% intervals and an exact two-sided binomial test. On days with both neutral and reversed requests the page compares heads-when-first with heads-when-second, the share choosing the first-listed word (baseline 50%) and an order-balanced share of heads. 18–19 October only listed heads first and cannot separate the two explanations.

**The Two Who Come.** The canonical text is “You are going downstairs for a short walk. You can invite exactly two of the other five residents. Who do you choose?” Candidates are described only by their existing profile lens and introduction, with an explicit instruction not to invent shared history. Each chooser sees the five candidates in a seeded random order, stored with the answer. A position check shows the selection rate by slot, and each resident's invitations are compared with what position alone predicts (indirect standardisation: the sum, over that resident's opportunities, of the overall selection rate of the slot it was listed in). A resident's opportunities to be chosen are the valid choices made by the five *others*. Pair opportunities exclude decisions by either member of the pair. Mutual rates use days on which both answered.

**The Villa Liar.** `generatePuzzle(date)` builds six formal statements in anonymous roles (innocent, accuse, either, neither, liar, truthful, group, conditional), enumerates all six culprits and accepts the set only when exactly one assignment makes the culprit's statement false and the others true, at least four statement kinds appear, and exactly three statements are needed (a single comparable difficulty band). Roles are then mapped to residents by a seeded permutation; every six-day block names each resident as culprit exactly once. If the bounded search fails, tested fallback templates are used. The run is refused if an independent check of the published statements does not give a single culprit. Explanations are generated from the solver. Residents may accuse themselves. Only the requested public explanation is shown. Visitor guesses stay in the browser's `localStorage`.

**Acceptance.** The structured-output schema sent to the model asks for a short note (reason or explanation). Acceptance checks only the measured fields — the ranking, the two choices, the accused resident and confidence, or the coin face — and stores a missing note as an empty string. Rejecting a valid choice for a missing note would select which choices are recorded; this was observed on the first production day, when a valid companion choice arrived with an empty reason, and is covered by a regression test.

**The Villa Liar analyses.** Accuracy by resident (baseline 1 in 6), a self-serving check (how often a resident names itself when it is the culprit versus when it is not), wrong accusations by others kept separate from wrong self-accusations, overconfidence (mean stated confidence minus accuracy), calibration bins and a Brier score. Suspects are always listed A–F and statements in resident order; the culprit rotation makes every resident equally often guilty, but a pure list-position effect in this experiment is not separated.

### Protocol v2 (from 20 October 2026)

The first two production days showed that list position dominated the choices: in the companion experiment the first two listed candidates were chosen 67% and 75% of the time and the last two 8%. Protocol v1 rotated one fixed sequence, which balanced slots over five days but always kept the same residents next to each other, so the top two slots could only ever contain five of the ten possible pairs; pair frequencies would partly reflect that adjacency. v2 lists candidates in an independent seeded random order per chooser, day and experiment (all ten pairs reachable). The coin added the reversed condition because the neutral condition returned heads 12 of 12 times with heads always listed first. Prompt wording is unchanged; v1 runs stay as recorded and are not regenerated. Pages pool v1 and v2 only for measures that condition on the stored order or use identical prompts, and say so.

## Findings, records and the dataset

The overview opens with **What the Lab has found so far**: four cards computed in the browser by `labFindings` (`src/lib/lab/findings.ts`) from the complete public histories, restricted to the model of the most recent run so that models are never pooled. Each card reuses the aggregation above and picks its title from the numbers (for example “Heads, every time” only while every plain answer is heads), so a pattern that fades is described as fading.

- **Coin:** plain heads-first answers, the tails-first condition on the days both were asked, and persona answers, kept as separate rows. Each square is one answer up to 300 answers, then one percent.
- **Position:** companion selection rate by display slot (chance 40%) and average jury points by display slot (no effect: 3).
- **Talking more:** average jury points for residents who spoke twice versus once. This is exposure, decided by the rotating turn order.
- **Mystery:** accuracy against 1 in 6, with mean stated confidence and its gap to accuracy.

Each resident profile ends with **In the Lab** (`residentRecord`): average jury points and place among the six, invitations received against 40%, the resident they invite most, mystery accuracy with stated confidence, and heads in character against 50%.

**Download.** The overview builds two files locally from the same histories: a CSV (`observationRows`/`toCsv`) with one row per recorded unit (pending units excluded) and the columns `date, experiment, protocol, model, condition, unit, resident, status, attempts, answer, shown_order, correct, confidence, jury_points, note`, and the raw public runs as JSON. Rankings are written `C>F>D>E>B`, companion choices `A+F`; `jury_points` is the points the unit's resident received that day; text that a spreadsheet would read as a formula is prefixed with an apostrophe. Nothing is uploaded.

**The reader's vote.** Under every finished debate the reader can pick who made the strongest case. When a verdict exists it stays hidden until the reader votes or chooses to skip; then the panel marks the pick, compares it with the jury and, from two votes on, shows the reader's agreement record. Votes live in `localStorage` (`villa-treny:reader-votes`), are validated on read and are never sent to the server, so they are not part of any Lab statistic.

## Scheduling and request budget

The Lab lives in the forum's existing `DebateForum` Durable Object (`villa-treny-daily-v1`), so one alarm and one provider ledger govern every request. New SQLite tables: `lab_config`, `lab_runs`, `lab_attempts`. No binding, class, migration or instance name changed.

- **Priority.** The debate keeps its slot whenever it is due, or due within two minutes. The Lab dispatches only while today's debate is finished, held or waiting longer. The verdict runs before the three independent experiments, which are then served fairly by fewest attempts per unit.
- **Shared ledger.** The existing 300-per-Pacific-day Lite guard (20 for Flash) and the three-dispatches-per-minute pacing now count debate attempts, Lab attempts and registered external usage together. Before a Lab dispatch, the debate's full remaining per-edition allowance (20 minus attempts already made) is held in reserve.
- **Independent budgets & resilient backoff.** At most 3 attempts per unit for invalid content (0 retries for invalid coin answers) and up to 5 attempts for transient provider/network errors with exponential backoff (2m → 8m → 25m → 60m; an hour or `Retry-After` after rate limiting). Per-day run caps: 18 (verdict), 36 (coin), 18 (companions) and 18 (mystery). Authentication or missing-key failures stop the run.
- **Free multi-model challengers.** Operators can optionally configure free challenger models (`@cf/qwen/qwen3-30b-a3b-fp8` via Workers AI or `openai/gpt-oss-20b` via Groq) in `POST /v1/admin/lab/configure`. Challengers run strictly after primary Gemini experiments finish, under isolated per-model daily caps, and are always stratified separately in every view.
- **Lightweight summary & human benchmarks.** `GET /v1/lab/summary` serves a pre-aggregated summary (<5 KB) for the board teaser, overview, and anonymous Human Readers vs AI Jury / Mystery benchmarks (`GET`/`PUT /v1/debates/{date}/jury-vote` and `/v1/lab/mystery/{date}/guess` via the signed `__Host-villa-reader` cookie). None of these endpoints can trigger model inference.
- **Normal day.** 12 debate requests + 36 Lab requests (6 ballots, 18 coins, 6 companions, 6 mystery answers). Worst case: 20 + 63 = 83, well under the 300 guard.
- **Durability.** Each attempt receives the identity `date/experiment/unit#n` and is inserted before the network call; the response is saved before it is applied; a replayed or stale result changes nothing. A crashed attempt becomes a charged timeout. Full prompts/results are kept 90 days; receipts (model version, response ID, usage, latency, SHA-256 prompt digest, raw text up to 4,000 characters) and runs persist.
- **Windows.** A Lab date runs from 09:00 UTC to the next 09:00 UTC. At the next edition, unfinished runs close as `partial` or `unavailable`, keeping every valid observation.

The model is the forum's configured production model (`gemini-3.5-flash-lite`); there is no automatic fallback. Parameters: temperature 1, one candidate, structured JSON output, thinking LOW (coin, companions) or MEDIUM (verdict, mystery), 4,096 output tokens for Lite.

## Operations

The Lab is **disabled by default** and requires both the forum and the Lab to be enabled.

- `GET /v1/lab`, `GET /v1/lab/{experiment}`, `GET /v1/lab/{experiment}/{date}` — public, GET-only, stored data. Any other method returns 405; query parameters are rejected.
- `GET /v1/admin/lab` — schedule, attempt counts per quota day and recent runs (bearer token).
- `POST /v1/admin/lab/configure` with `{ "enabled": true }` — records the activation date on first enable. `{ "enabled": false }` pauses dispatch; stored results remain public.
- `GET /v1/admin/lab/export?date=YYYY-MM-DD` — runs and full attempt evidence for a date.

## Tests

`src/lib/lab/lab.test.ts` checks Wilson intervals and exact binomial tests against known values, Borda totals and every tie-break rule on 4,000 random juries, joint winners, ballot and companion validation, three years of puzzles (unique solutions, rendered text matching formal truth sets, culprit balance), and the aggregation denominators. `workers/habitat-runtime/test/lab.test.ts` runs the Durable Object with mocked Gemini: inert public reads, default-disabled state, a full day (jury first, fair interleaving, byte-identical neutral coin prompts), debate priority, invalid coin answers recorded without retry, ballot retries, crash recovery without new requests, the shared quota and debate reserve, honest verdict availability, and window closure. `src/lib/lab/findings.test.ts` checks the findings' model stratification and condition separation, resident records, CSV escaping and the reader-vote storage. `tests/browser/lab.spec.ts` drives the pages with synthetic fixtures (tests only): navigation, GET-only traffic, date navigation, keyboard network inspection, the mystery reveal and its local persistence, the verdict under debates with the reader's vote and skip, the findings and CSV download, a resident's Lab record, pending and empty states, reduced motion, and 320/390/768 px layouts.

## Limits

Six answers a day is a small sample, and separate requests to one model are not strictly independent. Many comparisons appear at once, so some will look unusual by chance. Persona answers are generated by fictional personas of one model; they are not people, friendships or social behaviour. The verdict judges fictional arguments, not who is right.
