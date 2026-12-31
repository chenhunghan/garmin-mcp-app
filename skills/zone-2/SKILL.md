---
name: zone-2
description: Explain what Zone 2 is physiologically, find the user's Zone 2 heart-rate range from Garmin watch data, and judge whether a run stayed in it. Use when the user asks what Zone 2 is, what heart rate their easy runs should be, or whether a run was really Zone 2. For configuring Garmin zone settings and methods use heart-rate-zones; for threshold workouts use lactate-threshold; for weekly review use training-review.
---

# Zone 2

Zone 2 has no single agreed definition. Your job is to show the competing
definitions with their sources, compute what each means for this user's
numbers, and let the user choose. Never average definitions away or
silently pick one.

## Grounding rule

Every factual claim below traces to a paper or named source in
references/claims.md. Before answering, always read the Known gaps
section of references/claims.md. Read the relevant claims.md section
whenever you cite a number, name a conflict, or the user asks about
dose, benefits, or a specific paper. If a detail is still unclear after
that, read the cited paper; if you cannot, say so and mark the claim
unverified. Never fill gaps from model memory; known gaps are listed at
the end of references/claims.md.

## What Zone 2 is — the competing definitions

Present these as alternatives, not as one truth:

- **Just below LT1/VT1, lactate ~1–2 mmol/L steady** — expert consensus
  (Sitko et al. 2025). Sustainable 1–3 h without heart-rate drift.
- **Below 2 mmol/L, maximal fat oxidation** — San-Millán's metabolic
  definition (San-Millán & Brooks 2018). Note FatMax occurs *before*
  2 mmol/L in his own data; his prescription sits between the two.
- **60–70% of max HR** — common watch default and several coaches.
- **70–80% of measured max HR** (consensus table 67–82%) — Sitko et al.
  2025 summary; Attia/San-Millán starting range. Warning from the same
  sources: 70% vs 80% can mean lactate 1.7 vs 5 mmol/L in one person.
- **Talk test** — two calibrations conflict: comfortable full
  conversation (several coaches) vs strained-but-sustainable speech with
  easy chat counting as Zone 1 (San-Millán). Speech turning slightly
  uncomfortable tracks the first threshold (Foster et al. 2008,
  abstract only; Bok et al. 2022).
- **Fixed percentages are weak anchors** — in 100 people, LT1 fell at
  60–90% of max HR (Iannetta et al. 2020, abstract only, cycling); a
  review calls fixed percentages of max of "little merit" (Jamnick et al. 2020).
- **LT1 itself is disputed** — one vendor/coach line argues LT1 has no
  consensus definition, meter error (~0.25–0.3 mmol/L) exceeds the
  signal, and FatMax should replace it. No paper cited for that claim;
  label it as such.

Whether Zone 2 is uniquely best for mitochondria is also contested:
San-Millán says maximal; Storoschuk et al. 2025 (abstract only) finds
the evidence does not support best-intensity claims in the general
population; Mølmen et al. 2025 finds similar mitochondrial gains
(+23–27%) across intensities with frequency mattering more. Read
references/claims.md when the user asks about benefits or dose.

## Find it from watch data

Fetch, in order:

1. `get-heart-rate-zones` — current zones and their basis.
2. `get-resting-heart-rate` over the last 30 days and
   `get-user-settings` — resting HR range and median, age, threshold
   values (settings has no max-HR field; max HR is `maxHeartRateUsed`
   from step 1, and its provenance — measured, auto-detected, or
   age-formula placeholder — is not exposed; present %max ceilings as
   conditional on the stored value and ask the user how it was set).
3. `get-lactate-threshold` — Garmin's estimate; treat as estimate, not
   measurement. If `heartRate` is null
   or absent — likewise a null `lactateThresholdHeartRate` with
   `thresholdHeartRateAutoDetected: false` in settings — Garmin has
   no estimate; say so plainly and never compute from a missing value.
4. Easy runs from the last 4 weeks via `get-activities-by-date` (it
   returns 20 results by default and does not paginate automatically:
   pass `limit: 100` and page with `start` until a short page comes back,
   so no runs are silently omitted) —
   low-classified per the classification rules below — then
   `get-activity-hr-zones` / `get-activity-splits` for the one or two
   most recent representative sessions: time-in-zone and drift, not
   average HR. If no easy run falls in 4 weeks, extend to 8 weeks and
   say so; drift comparisons stay same-season only. Treadmill easy
   runs are valid for the HR-ceiling question (HR is HR) but their
   pace is not comparable to outdoor; prefer an outdoor representative
   session and say which you used.

Windows are inclusive of today: "last 30 days" means today and the 29
days before it; "last 8 weeks" means the 56 days ending today.

## Classifying activities (do not guess from names)

`get-activities-by-date` with `activityType: "running"` also returns treadmill runs. Inspect each activity's `activityType.typeKey` (`running` vs `treadmill_running`); never trust the filter.

Drop junk before any count, volume, or selection, and report how many you dropped: duration < 10 min, distance < 1 km, or average pace slower than 12:00/km (aborted/walk entries).

Classify intensity by data, in this order; the activity name is only a way to find candidates, never the basis, and if name and data disagree trust the data and say so:
1. `trainingEffectLabel`: RECOVERY / AEROBIC_BASE = low; TEMPO / LACTATE_THRESHOLD / VO2MAX / ANAEROBIC_CAPACITY = hard.
2. If the label is missing or unrecognised, use HR against stored max HR: hard = average HR ≥ 82% of max, or ≥ 10 min at/above 85% of max (from `hrTimeInZone_*` / `get-activity-hr-zones`); low = average HR < 78% of max and < 5 min at/above 85%.
3. Anything else is "mixed/unclassified" — report it as such; do not force it into low or hard to make shares sum to 100%.

These cut-offs are operational conventions for bookkeeping on the user's data, not sourced physiology; classification inherits any error in the stored max HR. "Longest run" = greatest distance among non-junk runs in the window; state its date and whether it was treadmill. "Representative session" = the most recent eligible session of median-ish duration (30–75 min for easy), outdoor preferred; a second one at least 7 days earlier. State which sessions you picked and why.

Notes:

- Use the per-km splits for drift/per-km HR before reaching for
  chart data. A single lap covering the whole run still cannot
  show within-block HR progression finer than 1 km — use
  `get-activity-chart-data` for that (e.g. last-20-min average HR of
  a threshold block).
- Report time in zone including below-Zone-1 time, as shares of the
  run's total duration, using the session's own hr-zone boundaries.
- Detail tools can fail on treadmill/indoor activities (splits/hr-zones failures observed). On failure, don't retry the same call or treat missing data as zero — use the activity summary or the next comparable outdoor run, and disclose the substitution.

A watch cannot measure lactate or FatMax. Say so. What watch data can
do: show whether easy runs stay under a chosen ceiling, and whether HR
drifts at constant pace (drift ~5–10 bpm over 60 min is typical for a
trained runner; >15 bpm suggests too hard, heat, or dehydration —
compare same season only). That band assumes ~60 min at constant
pace. For shorter runs or varying pace, report the observed change
descriptively and say the band does not apply; do not scale it.

## Zone 2 ceiling under each method, user chooses

This section computes what each method means for the Zone 2 ceiling
only. Configuring the watch's zone settings themselves — method
trade-offs, max/resting HR testing, entering values — belongs to the
heart-rate-zones skill; hand off there once the user picks a ceiling.

Compute each option from the user's real numbers and show the resulting
Zone 2 ceiling in bpm side by side. These are ceilings, not ranges.
Where a source gives only a ceiling (notably %HRR), present a ceiling;
do not invent a lower bound to complete a range. Round computed
ceilings to the nearest bpm.

1. **% max HR** — needs a measured max; 220−age is rejected by most
   sources as sole basis. Show both 60–70% and 70–80% ceilings and the
   conflict between them. Compute from the stored max but present
   ceilings as conditional on it (provenance not exposed, see fetch
   step 2); if it was never tested, say the %max ceilings inherit that
   uncertainty — configuring a tested value is heart-rate-zones' job.
2. **% heart-rate reserve** — target = (max − resting) × % + resting.
   Sources use <74% HRR as safe aerobic; Daniels EMTIR easy zone is
   59–74% HRR, which lands in Garmin's Zone 1, not Zone 2 — warn about
   numbering mismatch.
3. **% lactate-threshold HR** — anchor on `get-lactate-threshold` or a
   field test. No complete %LTHR five-zone table exists in the sources;
   do not present one as sourced. Fragment only: Zone 2 at 80–90% of
   threshold HR (coach, no paper). If
   Garmin has no estimate (above) and no field test has been run, this
   method cannot be computed — state that and fall back to % max HR,
   % HRR, and the talk test.
4. **Talk-test anchored** — no formula; walk the user through the
   protocol in references/claims.md (3-min steps, ~30-word passage,
   first uncomfortable stage ≈ LT1; that HR is a ceiling, not a target).

State what each option assumes and where sources disagree. The user
picks a ceiling; changing the watch settings to match is the
heart-rate-zones skill's job. No tool here writes zone settings.

## Dose, briefly

Sources conflict by training volume. San-Millán: 1×/week regresses,
2× maintains, 3× adapts, 4× ideal; 1–1.5 h per session, frequency
before duration. Counterpoint: polarized 70–80% low intensity assumes
8–10+ h/week; at 3–6 h/week several sources prescribe 1–2 Zone 2
sessions plus 2–3 short hard ones. Ask the user's weekly hours before
recommending either. Detail in references/claims.md.

## Output shape

Definitions in conflict, the user's numbers under each, one clear
choice for the user to make, and what you could not verify. Keep it
short; depth lives in references/claims.md.
