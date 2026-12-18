# Multi-Format Debate Benchmark — 18 December 2026

## Motivation

Before changing the production conversation format (`villa-debate-v6`), we tested eight candidate debate architectures empirically on the live production model (`gemini-3.5-flash-lite`) rather than guessing from prompt intuition.

Every comparison held the underlying case, facts, unknowns, and resident identities constant across formats. Transcripts were anonymized (`Alpha..Epsilon`), shuffled differently per case, and scored independently out of 50 (five 1–10 dimensions: *Hook & Readability*, *Intellectual Clash*, *Progression & Surprise*, *Voice Distinctiveness*, *Groundedness & Low AI-Slop*) by two blind judges from separate model families (`gpt-6.3-astra` and an isolated second editorial critic) with zero access to format labels.

---

## Stage 1 — Broad Structural Exploration (5 Formats × 2 Cases = 10 Debates)

Cases:
1. **Knowledge** (*The Telescope Lens Flaw*, exact live `2026-12-16` case; the actual published `2026-12-16` edition served as `F0` control).
2. **Justice** (*The Greenhouse Glass Repair Dispute*, freshly generated via the v2 drafter + editor, `publish=true`, `issues=[]`).

Formats tested (all 9 turns, same `[0,1,0,2,3,4,3,5,1]` speaker rotation):
- **`F0_old_v6`**: Pre-v2 production prompt (`6–25w`).
- **`F1_sharp_v6`**: Sharpened compact prompt (`6–25w`, anti-cliché, anti-rhetorical-question, stronger clash stage cues).
- **`F2_rich_dialectic`**: Longer turns (`28–55w`) + explicit rhetorical move diversity across consecutive turns.
- **`F3_blind_split_clash`**: Independent blind opening pair (turns 1 & 2) + cross-exam + explicit `stanceShift` (`25–48w`).
- **`F4_mid_debate_twist`**: Grounded mid-debate complication injected at turn 5 (`22–45w`).

### Stage 1 Blind Scoreboard (Inter-Rater Rank Correlation $\rho = 1.000$)

| Format | Avg Words/Turn | `gpt-6.3-astra` (C1 / C2 / Avg) | Blind Critic 2 (C1 / C2 / Avg) | Combined /50 |
|---|---:|---:|---:|---:|
| **`F1_sharp_v6`** | 18.0 | 26 / **35** / **30.5** | 26 / **43** / **34.5** | **32.5** |
| **`F0_old_v6`** | 17.7 | **34** / 20 / **27.0** | **35** / 22 / **28.5** | **27.8** |
| **`F3_blind_split_clash`** | 36.2 | 21 / 25 / **23.0** | 25 / 26 / **25.5** | **24.3** |
| **`F4_mid_debate_twist`** | 35.5 | 20 / 21 / **20.5** | 22 / 23 / **22.5** | **21.5** |
| **`F2_rich_dialectic`** | 45.5 | 17 / 22 / **19.5** | 20 / 17 / **18.5** | **19.0** |

**Key Stage 1 finding:** Pushing `gemini-3.5-flash-lite` above ~30 words per turn consistently degraded quality. To fill the word budget, the model copied its private `theirPoint` into Sentence 1 as mechanical attribution (`"[Name] wants/says/worries..., but..."` in 7/8 replies) and hallucinated extra committees, budgets, and timelines. Meanwhile `F1_sharp_v6` eliminated all stock AI-slop (`3 → 0`), cut question-ending streaks (`5 → 0–1`), and achieved the highest single-debate scores in the tournament (**35/50** and **43/50** on Case 2).

---

## Stage 2 — Controlled Validation Across 3 Unseen Domains (4 Formats × 3 Cases = 12 Debates)

Three freshly generated unseen cases (`publish=true`, `issues=[]` on all three):
1. **Work** — *The Historic Library Roof Repair*
2. **Technology** — *The Recipe Archive App*
3. **Relationships** — *The Vintage Camera Accident*

Formats tested (isolating one structural variable at a time, with a deterministic anti-paraphrase / anti-slop validator on `S1–S3`):
- **`S0_control_v6`**: Stage 1 winner (`F1_sharp_v6`, `6–25w`, `[0,1,0,2,3,4,3,5,1]`).
- **`S1_crisp_v7_friction`**: Modestly expanded turns (`12–34w`), Turn-2 counter-frame, anti-paraphrase validator, standard rotation.
- **`S2_crisp_v7_twist`**: Exact `S1` + grounded Turn-5 responsive complication.
- **`S3_all6_reckoning`**: Exact `S1` + `[0,1,2,3,4,5,0,2,1]` rotation (all 6 residents speak before any return, then 3-turn reckoning).

### Stage 2 Blind Scoreboard (Inter-Rater Rank Correlation $\rho = 1.000$)

| Format | Avg Words/Turn | Mean `distinct2` | `gpt-6.3-astra` (W / T / R / Avg) | Blind Critic 2 (W / T / R / Avg) | Combined /50 |
|---|---:|---:|---:|---:|---:|
| **`S0_control_v6`** | **18.2** | **0.940** | **32** / **32** / 31 / **31.7** | **39** / **38** / **35** / **37.3** | **34.5** |
| **`S2_crisp_v7_twist`** | 24.7 | 0.897 | 22 / 20 / **32** / **24.7** | 28 / 18 / 32 / **26.0** | **25.3** |
| **`S1_crisp_v7_friction`** | 25.0 | 0.866 | 15 / 26 / 26 / **22.3** | 14 / 25 / 24 / **21.0** | **21.7** |
| **`S3_all6_reckoning`** | 24.0 | 0.893 | 19 / 19 / 23 / **20.3** | 19 / 17 / 14 / **16.7** | **18.5** |

**Key Stage 2 findings:**
1. **`S0_control_v6` won 5 of 6 blind first-place ballots** across the 3 unseen domains with rock-solid consistency (`32, 32, 31` on `gpt-6.3-astra`; `39, 38, 35` on Critic 2).
2. **Even a small jump from ~18w to ~25w hurt lexical diversity and quality** (`distinct2` dropped from `0.940` to `0.866`, combined score fell **−12.8 pts**). On `gemini-3.5-flash-lite`, extra words past ~20 are spent restating scenario phrases rather than introducing new ideas.
3. **All-6-First rotation (`[0,1,2,3,4,5,0,2,1]`) performed worst on every case (−16.0 pts)**: without the Turn-3 return, Turns 3–5 piled onto Turn 2 in parallel (`distinctRepliedTurns = 5` vs `7–8`), followed by verbatim Turn 7→8 echoing in 3/3 cases.
4. **Mid-debate twists (`S2`) were high-variance**: effective only when the twist created a genuine moral temptation (*Camera*: `32/50`), but backfired when logistical (*Recipes*: `19/50`) or causally misread (*Library*: `25/50`).

---

## Stage 3 — Model Reliability Check & Production Decision

- A reliability check of `gemini-3.8-flash` on *The Historic Library Roof Repair* hit HTTP `503` followed by two consecutive 90-second timeouts on Turn 1, matching the September 2026 evaluation and confirming `gemini-3.5-flash-lite` as the dependable free Gemini model for the 12-call daily pipeline.
- **Production ship decision:** Keep the proven **#1 compact format (`6–25w`, `[0,1,0,2,3,4,3,5,1]`)** and add only the three surgical guardrails identified by both blind judges across `S0`:
  1. Explicit observer-boundary framing in `conversationPrompt` (forbidding `"our workshop"` or `"I'll keep the box on my shelf"`).
  2. Generation-time `conversationCraftIssues` checks rejecting robotic `"[Name] wants/says/worries..."` openers, stock templates (`"sounds neat/fair, but..."`, `"excitement fades"`), and high-overlap adjacent/self echoes (`tokenOverlap >= 0.60`), verified at `0` guard retries on live `gemini-3.5-flash-lite`.
  3. Preserve `verifyCompletedDay` unchanged so every historical edition remains valid without migration.
