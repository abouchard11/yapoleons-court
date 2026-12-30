# Per-DAU cost ledger (COST-03) + degradation path (COST-04)

**Requirement:** COST-03 (a written per-DAU LLM-call + cost ledger with a target ceiling) · COST-04 (a live, testable degradation/fallback path under load).
**Must-nail #3:** a daily AI game with an unbounded per-DAU spend and no degradation lever is one viral day from a shutdown. This doc makes the ceiling **explicit** and the safety valve **real**.
**Companion:** `scripts/cost-ledger.mjs` — the read-only aggregation that produces the live numbers below.

---

## 1. The per-round envelope (≤ 3 judged turns)

A completed round has **at most 3** judged turns, and a judged turn normally makes one Gemini call. Verified in code (COST-01, already shipped):

| Call | Source | Mode | Count | Note |
|------|--------|------|-------|------|
| Greeting | `api/court-greeting.js` | — | **0** | Fixed lines chosen from round results, no model call. |
| Judge | `api/court-judge.js` | `judge` | **≤ 3** | One per turn, hard 3-turn cap (`MAX_TURNS = 3`). |
| **Total** | | | **≤ 3** | **At most 3 judged turns per completed round.** |

This ceiling on judged turns is model-agnostic: it holds regardless of price. The 3-turn cap is the primary economic bound; the ≤3 envelope is what the gate below asserts.

It counts turns, not requests. A retry after a failed call, or a switch to the fallback model, sends one more request for the same turn. The `calls` figures in the ledger are log rows with status 200, so they also include blocked replies and cached reactions, which make no model call.

---

## 2. The GATE (model-agnostic) + the pinned budget

The cost gate is stated in **tokens**, not dollars, so it survives a price change:

```
GATE:  avg judged turns/round ≤ 3    (the envelope above)
  AND  avg total_tokens/DAU ≤ BUDGET_TOKENS
```

**`BUDGET_TOKENS = 20000` — PROVISIONAL. Refine against the live baseline.**

**How the provisional number was pinned (from the envelope, not measured):**
- A judge call carries the full baseline system prompt + the framed scene + the player reply + the rubric directive, and returns a small structured JSON reaction plus a `thinkingLevel:'low'` thought budget. Estimate ≈ 2.5–3.5K total tokens/judge call.
- A worst-case completed round (3 judged turns) ≈ `3×3K` ≈ **9K tokens**, with headroom to ~12K for long replies/scenes.
- Assuming ~1 completed round / DAU / day (a **daily** game — one scored round per player per day by the `court_rounds` replay lock), the per-DAU token draw ≈ the per-round draw. **20,000 tokens/DAU/day** was pinned when a round could make 5 calls (≈ 12–15K tokens), so it now sits well above the worst-case single round. Tighten it with the first live measurement.
- **This is a ceiling to measure against, not a measured baseline.** Run `node scripts/cost-ledger.mjs --days 7` once real traffic accrues and re-pin `BUDGET_TOKENS` to `~1.3×` the observed `tokens/DAU` p90. Mark the refined value with its measurement date.

**Reporting both numbers:** the ledger reports the **token tally** (durable, model-agnostic — the gate) AND the **$ translation** (model-specific — the business number). The token tally is the one that does not rot.

---

## 3. The $ translation (gemini-3.5-flash, verified pricing)

**Pricing — VERIFIED 2026-07-01 at https://ai.google.dev/gemini-api/docs/pricing.**
**⚠️ D-08: pricing ages in months, not years. RE-VERIFY at that URL at execution time and bump `PRICING_VERIFIED_ON` in `scripts/cost-ledger.mjs`.**

| Model | Input ($/1M tok) | Output ($/1M tok) | Role |
|-------|------------------|-------------------|------|
| **gemini-3.5-flash** | **$1.50** | **$9.00** | Primary (judge). The ledger prices the aggregate at THIS rate. |
| gemini-2.5-flash (fallback) | $0.30 | $2.50 | Cheaper fallback. Cost is **dominated by 3.5-flash + thoughts tokens.** |

**Thoughts/thinking tokens are billed at the OUTPUT rate** (confirmed at the pricing page + the thinking docs). `normalizeTokenUsage` folds `thoughtsTokenCount` into the token columns; the $ formula bills them at output:

```
per-call $   = prompt_tokens/1e6 * 1.50  +  (output_tokens + thoughts_tokens)/1e6 * 9.00
per-day  $   = Σ(per-call $ for that day)
per-DAU  $   = Σ_days(per-day $) ÷ DAU-days,   where DAU-days = Σ_days(distinct court_rounds.player_id that day)
```

**Denominator = DAU-days, NOT peak-day DAU.** The window total is divided by **DAU-days** — the sum of each day's distinct-player count — which is identical to the DAU-weighted average of each day's (daily cost ÷ daily DAU). Dividing a multi-day total by a single day's headcount (e.g. the peak day) understates the denominator and **overstates** per-DAU, so the ledger uses DAU-days. (`scripts/cost-ledger.mjs` reports DAU-days as the divisor and carries peak-day DAU as a labelled diagnostic only; pinned in `scripts/cost-ledger.test.mjs`.)

**Worked $ at the provisional budget (gemini-3.5-flash):** a 20,000-token DAU whose split is ~70% input / ~30% output+thoughts (structured JSON output is small; prompts dominate) ≈ `14000/1e6*1.50 + 6000/1e6*9.00` ≈ `$0.021 + $0.054` ≈ **~$0.075 / DAU / day** as the ceiling. The live `cost-ledger.mjs` prints the actual per-DAU $ from real token rows (do not treat this worked figure as measured — it is the ceiling arithmetic). Because the fallback model is ~5–3.6× cheaper, any fallback traffic only pushes the real number BELOW this 3.5-flash ceiling.

---

## 4. The per-DAU method (why obs stays player-anonymous — D-07)

`court_observability_events` has **NO `player_id` column — by design.** A token row is never joined to a player identity; that is the no-PII / COPPA-safe posture. So the per-DAU **denominator** does not come from the obs table.

**Denominator = distinct `court_rounds.player_id` per day** (an aggregate ÷ a headcount, never a per-player token join):

```sql
-- token/$ aggregate: grouped by calendar day + mode (status_code = 200)
select date_trunc('day', created_at) as day, mode,
       count(*) as calls,
       sum(prompt_tokens)  as in_tok,
       sum(output_tokens)  as out_tok,
       sum(thoughts_tokens) as think_tok,
       sum(total_tokens)   as total_tok
from court_observability_events
where created_at >= now() - interval '7 days' and status_code = 200
group by 1, 2;
-- $ = in_tok/1e6*1.50 + (out_tok+think_tok)/1e6*9.00   (gemini-3.5-flash, verified 2026-07-01)

-- DAU denominator: distinct players per day, from court_rounds (NOT obs)
select day, count(distinct player_id) as dau
from court_rounds
group by day;

-- per-DAU = (aggregate token/$ for the day) ÷ (that day's distinct-player count)
```

`scripts/cost-ledger.mjs` performs exactly this: it reads the obs rows (reusing the service-role read path of `api/_yapoleon-observability.js` — no new writer, D-08), groups by day + mode, translates to $, reads `court_rounds` for the distinct-player-per-day count, and divides. **It never carries a `player_id` into the token aggregate.** (Time-axis note: obs is timestamped `created_at`; `court_rounds` is keyed by an integer `day` from `getDayNumber()` — the script exposes both the per-calendar-day token table and the raw DAU-by-`day` map so the divide is transparent; over a steady window they align day-for-day.)

**Running it:**
```bash
node scripts/cost-ledger.mjs            # last 7 days, human-readable
node scripts/cost-ledger.mjs --days 30  # wider window
node scripts/cost-ledger.mjs --json     # machine-readable (for a dashboard/CI check)
# requires SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY (server-only; never VITE_)
```

---

## 5. Degradation path (COST-04)

**The problem:** a daily AI game with an unbounded per-DAU spend is one viral day from a shutdown. COST-04 ships a **live, testable** safety valve so a spike degrades **gracefully** (cheaper, still-playable rounds) instead of silently blowing the cost model. M1 ships the **manual** path; auto-triggers are deferred (see §5.4, D-10).

### 5.1 The lever ORDER (D-09 — cheapest quality-hit first)

D-09 specifies degrading in order of least→most player-visible quality loss:

1. ~~**Shed the optional "what swayed him" reveal**~~ — **DOES NOT EXIST in M1. See §5.2.**
2. **Cached generic in-voice reaction** — the primary live lever (`DEGRADE_MODE` branch). §5.3.
3. **Cap / queue concurrent rounds** — the app-level concurrency damper. §5.3.

### 5.2 Lever (1) is ABSENT in M1 — the reveal is folded into the one judge call

The D-09 lever list names "shed the optional 'what swayed him' reveal" as the cheapest degradation. **That lever does not exist in this codebase.** Verified by reading the render path:

- `src/share.ts` builds the share card from `heroLine` / `concessionLine` / `metaLine` — all derived from the **single judge call's `reaction`** field.
- `src/RoundScreen.tsx` `handleShare` renders that same single reaction; there is **no separate "what swayed him" model call** to shed.

The locked design floated an *optional* separate reveal call (Bet #3, design line 174) as a *possible* lever, but **M1 folded the reveal into the one judge call** (the reaction already names what swayed him — that IS the teaching moment, at no extra call). So there is nothing to "shed": dropping it would mean dropping the judge call itself, which the cached-reaction lever (§5.3) already does more gracefully.

**Net:** the M1 live levers are (2) cached-reaction + (3) concurrency cap. This is not a gap — it is the one-call economy working as designed (must-nail #3: one structured judge call per turn).

### 5.3 The M1 live levers (both = ZERO model calls, still-playable)

**(a) Cached generic in-voice reaction — `DEGRADE_MODE` (the primary lever).**
- Set `DEGRADE_MODE=1` (Vercel env). The judge (`api/court-judge.js`) short-circuits **after** the moderation pre-filter and **before** the model loop, serving a fixed in-voice `CACHED_REACTION` with **zero** model calls.
- **The round stays playable and coherent:** `favorDelta` is still derived server-side by `deriveFavorDelta` from neutral axis scores — the meter moves, the HARD INVARIANT holds (no cost/degrade signal enters the rubric or threshold), and the response is a valid `JudgeResult`.
- The cached line passes the SAFE-01 output bound (no slur/strong profanity; targets no one; names no specific player reply) — asserted in `api/court-judge.degrade.test.js`.
- Read at **request time**, so toggling the Vercel env takes effect immediately (no redeploy).

**(b) App-level concurrency damper — `MAX_CONCURRENT_JUDGE` (default 40).**
- An in-process counter of in-flight judge requests. Over the threshold, a request takes the **same** cached-reaction path (0 model calls) instead of calling the model.
- **Best-effort, single-instance** (accepted imperfect): Vercel **Fluid Compute** runs multiple requests per instance and auto-scales concurrency to ~30k (Hobby/Pro) — there is **no native per-project concurrency dial**. The counter is a real cost damper under a spike on a single warm instance, not a global cap.
- The counter increments before the model section and decrements in a `finally`, so every exit path (success, parse error, upstream error, exception) releases the slot.

### 5.4 The account-level hard stop — Vercel Spend Management (the real kill switch)

The app-level damper is per-instance and best-effort. The **durable** backstop is **Vercel Spend Management** (Dashboard → Settings → Billing → Spend Management):

- Set a **$ threshold**; Vercel notifies at **50% / 75% / 100%**.
- At **100%** it can **pause production deployments** (visitors get `503 DEPLOYMENT_PAUSED`) or fire a **webhook**. This is the account-level cost cap the in-process counter cannot fully guarantee.
- **Recommended M1 threshold: ~$50/month.** Rationale: the projected M1 spend (per §3, ~$0.075/DAU/day ceiling × a small early DAU) is far below $50/mo, so $50 is comfortable headroom that still catches a genuine runaway (a denial-of-wallet spike or a pricing surprise) within a day. Raise it as real DAU grows; the ledger (`scripts/cost-ledger.mjs`) tells you the real monthly run-rate to size it against.
- **Caveat:** Vercel checks spend every few minutes, so some overspend accrues past the line — it is a hard stop, not a hair-trigger. Configure it in the dashboard (it is not a repo env var).

### 5.5 Auto-triggers are POST-LAUNCH (D-10)

M1 ships the **manual** force-degrade flag + the concurrency damper so COST-04's path **exists and is testable now**. Automatic degradation (auto-detect a spike and auto-shed) is **deferred to post-launch (D-10)**. All the signals it needs are **already tracked** in `court_observability_events`, so wiring it later is additive, not a schema change:

| Auto-trigger (post-launch) | Obs column that feeds it | How it would hook in |
|----------------------------|--------------------------|----------------------|
| Rate-limit / quota spike | `is_rate_limited_429` (BOOLEAN) | A rolling count of 429s over a window flips `DEGRADE_MODE`-equivalent behavior on. |
| Latency degradation | `latency_ms` (INTEGER) | A p95 latency over a ceiling routes new requests to the cached path. |
| Spend overrun | (Vercel Spend Management webhook) + the ledger's per-DAU $ | The 50/75% webhook (or a scheduled `cost-ledger.mjs --json` check) trips degrade before the 100% pause. |

Until then, the operator flips `DEGRADE_MODE=1` manually when an alert fires, and Spend Management is the automatic account-level pause.

### 5.6 Reconciliation with ROADMAP Phase 4 success criterion #3

ROADMAP Phase 4 **success criterion #3** requires: *"a degradation/fallback path is live under load — a manual force-degrade flag serving a cached generic in-voice reaction + an app-level concurrency cap, backstopped by Vercel Spend Management."* It also carries the D-10 note that *"the 'shed the optional what-swayed-him reveal' lever does NOT exist in M1."*

**This section satisfies that criterion:**
- ✅ Manual force-degrade flag serving a cached in-voice reaction — `DEGRADE_MODE` (§5.3a).
- ✅ App-level concurrency cap — `MAX_CONCURRENT_JUDGE` (§5.3b).
- ✅ Backstopped by Vercel Spend Management — §5.4 (recommended ~$50/mo).
- ✅ The **"shed the optional reveal" lever is reconciled as NOT APPLICABLE in M1** (§5.2): the reveal is folded into the single judge call, so it is not a separable lever — the criterion is met by cached-reaction + concurrency cap + Spend Management, exactly as the ROADMAP D-10 note states. The wording is reconciled, not silently dropped.

---
