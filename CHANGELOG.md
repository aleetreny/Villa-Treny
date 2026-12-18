# Changelog

## 2026-12-18 — Multi-model Lab, controlled statistics, resilient scheduling and living habitat

- Hardened daily debate and Lab retries against transient provider outages: separated transport errors (`provider_error`, `timeout`, `network_error`, `rate_limited`) from content validation failures with up to 5 transient attempts and exponential backoff (3m → 12m → 35m → 90m for debates; 2m → 8m → 25m → 60m for the Lab), raising `LAB_DEBATE_GAP_MS` to 200 s.
- Ended the 36-seed and character-name repetition loop: expanded `CASE_SEEDS` to 84 varied seeds (7 per domain, rotating 2 per day), widened history windows to 60 stored days (36 draft / 24 editor), added dynamic `avoidNames` extraction, token-overlap case deduplication, anti-cliché turn guidance and non-default highlight prompts.
- Made the homepage resilient: `/` always presents the latest complete discussion and displays a quiet status ribbon when today’s edition is unfolding or held. Added an optional “Step through” table-focus playback mode around the six portraits.
- Added controlled statistical modelling and cross-experiment analysis in the Lab without external dependencies: L2-regularized Plackett–Luce ranking decomposition (separating net resident persuasion from speaking twice, opening primacy, late-turn recency and ballot slot with 95% confidence intervals), Walk vs Debate quadrant scatter with Spearman correlation, per-resident Coin persona spectrum with Pearson χ² homogeneity test, companion asymmetry/rigid-tie diagnostics, 14-day rolling drift charts, and Mystery v2 (`villa-liar-v2`) with balanced standard (3-clue) and hard (4–5-clue) puzzles plus ECE and wrong-answer confidence reporting.
- Added strict model stratification across every Lab page and free multi-model challenger support (`@cf/qwen/qwen3-30b-a3b-fp8` via Workers AI and `openai/gpt-oss-20b` via Groq, configurable per operator under isolated quotas that never touch Gemini’s allowance). Removed the 400-run history cap and added a lightweight `GET /v1/lab/summary` endpoint so `/` no longer downloads full coin history.
- Added anonymous “Human Readers vs AI Jury” and “Human Readers vs Residents” comparisons using the existing signed `__Host-villa-reader` cookie (zero accounts, zero model inference), plus an opt-in Web Audio retro cue toggle (off by default, muted under reduced motion).
- Connected `/rooms` read-only to the latest complete debate and today’s Lab companion choices while preserving all original pixel art, integer scaling and ambient movement.
- Added a Night Shift pixel-art SVG favicon, OpenGraph/Twitter metadata, removed public `.js.map` source maps and internal HTML comments, enabled Workers traces in `wrangler.jsonc`, and added a daily read-only GitHub Actions health check.

## 2026-11-02 — What the Lab has found

- Opened the Lab with four live findings computed from every stored answer: the coin's heads bias in both label orders and with personas, the effect of list position on invitations and jury points, the jury advantage of speaking twice, and mystery accuracy against stated confidence. Wording follows the numbers; models are never pooled.
- Added a CSV and raw JSON download of every Lab observation, built in the browser from the public API.
- Gave each resident profile an “In the Lab” record: jury points, invitations, favourite companion, mystery accuracy and coin tosses in character.
- Made the reader a seventh juror: a pick under each finished debate, made before the jury's verdict is revealed, with the comparison, a “your pick” marker and a running agreement record kept only in the browser.
- Added a Lab fact to the board's sidebar and documented the findings, record, dataset and vote in the README and `docs/lab.md`. No prompt, protocol, schedule, binding or quota changed; no visit requests inference.

## 2026-09-19 — Short turns that answer one another

- Replaced new editions' two fixed rounds with nine connected contributions. Every resident reads the earlier conversation, all six join in, and extra turns rotate by date.
- Let a direct question or answer stand on its own; brought residents' accepted costs and distinct voices into the prompts. Added clearer editorial checks for invented consequences and forced choices.
- Made the situation visible immediately and compacted posts around their original portraits, first names and actual response links. Earlier editions retain their text and round structure.
- Replaced rewritten recaps with two selected, verbatim contributions and exact author/source links; earlier summaries remain unchanged.
- Kept Gemini 3.5 Flash Lite, all saved editions, resources and quotas. New editions normally use twelve requests within the existing twenty-attempt cap.
- Recorded real simulations and unsuccessful alternatives in the [reader review](docs/reader-review-2026-09-19.md).

## 2026-09-18 — Shorter, more distinct conversations

- Introduced protocol v4 and character version 5: everyday English, stronger personal priorities and two brief paragraphs per post, with shorter replies.
- Tightened case selection around concrete actions, plausible constraints and losses that cannot disappear through a generic compromise.
- Focused each reply on its own and the target's actual opening; encouraged fair disagreement, useful agreement and explicit changes of mind.
- Added controlled feedback on validation retries and allowed summaries with no invented disagreement.
- Preserved earlier editions and their original profiles, text, exact quotes and links through the public archive contract.

## 2026-09-09 — Responsive reading and public deployment

- Replaced fixed outer margins with fluid gutters and responsive profile/room layouts; kept a readable prose measure.
- Kept all four main destinations visible on phones; added native room selection and generous touch controls.
- Removed generic button backgrounds, borders and padding from resident sprites without changing artwork, native dimensions or collisions.
- Replaced self-targeting round links with meaningful source references, focus/return navigation and dated copyable post URLs, including clipboard-denied recovery.
- Kept reading-view exit available during scrolling and fixed room/follow query navigation, browser history and stopping-follow location.
- Decoupled archive loading, validated its URL filters and added clear-filter recovery; guarded aborted responses and malformed fragments.
- Configured the owner-created Cloudflare token in the main-only production environment. Public source/artwork authorization is confirmed; the two projects remain separate.
- Added regression coverage across six viewport sizes and a WebKit touch flow. Refreshed the README screenshots and operating/design documentation.

## 2026-09-09 — Daily forum and independent delivery

- Established the daily forum as the main application: six fixed fictional perspectives, independent openings, rotating replies, linked summaries and a searchable archive.
- Published the first real edition with Gemini 3.5 Flash Lite. Gemini 3.8 Flash remains pending acceptance after provider failures.
- Added persistent, reversible recommendations expressing that a debate is worth reading.
- Preserved original portraits, room artwork, ambient movement and the historical economic experiment as separate recovery history.
- Added durable scheduling, per-attempt checkpoints, request budgets and tests that spend no inference quota.
- Saved the accumulated implementation, evaluations and source evidence in Git.
- Removed remaining cross-project navigation and API-origin configuration. Added verified releases from main, public commit identification, operator documentation and screenshots.

Historical extraction and art-preservation records remain in [extraction.md](docs/extraction.md) and the earlier Git history.
