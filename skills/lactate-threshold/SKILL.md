---
name: lactate-threshold
description: Explain LT1 and LT2, estimate them from Garmin watch data and field tests, and plan threshold training with workout options for the user to choose. Use when the user asks about lactate threshold, threshold pace or heart rate, tempo runs, or how to train at threshold. For easy intensity use zone-2; for race-time prediction use race-readiness.
---

# Lactate threshold

LT1 and LT2 are useful anchors with disputed definitions. Present the
competing claims with sources, estimate from the user's real data with
error bars stated, and let the user choose tests and workouts. Never
present one definition or one number as settled.

## Grounding rule

Every factual claim below traces to a paper or named source in
references/claims.md. Before answering, always read the Known gaps section of
references/claims.md. Read the relevant claims.md section whenever
you cite a number, name a conflict, or the user asks about dose,
benefits, or a specific paper. If a detail is still unclear after
that, read the cited paper; if you cannot, say so and mark the claim
unverified. Never fill gaps from model memory.

## LT1 and LT2 — definitions in conflict

- **LT1**: lactate first rises off resting level; roughly the Zone 2
  ceiling. Consensus places Zone 2 just below LT1/VT1 at lactate
  1–2 mmol/L, HR 70–80% of max (Sitko et al. 2025). Other sources put
  LT1 near 70% max HR, or 60–70%, or baseline +1 mmol/L; measured LT1
  spans 60–90% max HR across individuals (Iannetta et al. 2020).
  One vendor line argues LT1 is not a real threshold at all and FatMax
  should replace it; no paper cited there. Show all of this.
- **LT2**: steep lactate rise, heavy-to-severe boundary (VT2), roughly
  10K-to-half-marathon pace, holdable 30–60 min. HR about 90% max in
  one source, 85–90% in another. In trained runners LT1–LT2 can be
  only ~10 bpm wide.
- **MLSS**: production equals clearance; formally, lactate rises
  ≤1 mmol/L in the last 20 min of constant load. Direct testing needs
  multiple ~30-min trials and is impractical for most users. Elite
  LT2/MLSS lactate can be under 2 mmol/L, so fixed 4 mmol/L anchors
  mislead at the top end.
- **Critical speed/power** usually sits slightly above MLSS
  (16.4±1.3 vs 15.2±0.9 km/h, 10 well-trained males, Nixon et al.
  2021), yet VO2 stayed steady just above MLSS in that study — the
  "maximum steady state" label is contested.
- **"Tempo" is ambiguous**: LT1/marathon intensity in one system,
  LT2 for 20–40 min in others. Always ask or state which meaning.

## Estimate from watch data

Fetch:

1. `get-lactate-threshold` — Garmin's estimate (HR and pace). It is an
   estimate from HR/pace patterns, not a lactate measurement. One
   coach source claims ~5% error; Garmin's own tutorial makes no
   accuracy claim and notes hard efforts are needed for detection.
   Present both. If `hearRate` (spelled that way in the payload) is 0
   or absent, Garmin has no estimate for this user. A stale
   `hearRate: 0` record (dated months ago) means the same as no
   record — no estimate. Say so plainly,
   never report 0 as a threshold, and estimate from the % max HR
   ranges above, what the user actually held (step 3), and the field
   tests below instead. Enabling threshold auto-detection on the
   watch is the user's choice to offer, not assume.
2. `get-heart-rate-zones`, `get-resting-heart-rate` over the last 30
   days, `get-user-settings` — current anchors. In settings,
   `lactateThresholdHeartRate: 0` with
   `thresholdHeartRateAutoDetected: false` confirms no estimate
   exists; do not treat either 0 as data.
3. `get-activities-by-date` for the last 8 weeks plus splits for hard
   sessions (classification rules below) — cross-check threshold
   pace/HR against what the user actually held. If no hard session
   falls in that window, say so rather than extending silently.
   Outdoor hard sessions only for pace: treadmill pace is belt
   calibration, not measured pace, so a treadmill threshold session
   corroborates HR only. Any session whose name claims an intensity
   its data contradicts — e.g. "LT"/"threshold" classifying as low,
   or "Interval" classifying as aerobic base — is not evidence;
   flag the mismatch, trust the data, and do not use it as such. Sessions run at a prescribed threshold pace do not
   validate that pace; holding a target is circular evidence. Weight
   unprescribed hard efforts and field tests higher, and say when the
   only evidence is prescribed sessions.
4. `get-race-predictions` as a sanity anchor. Do not fetch
   `get-personal-records`: it returns unlabeled `typeId`s with
   unitless values that cannot be interpreted without guessing. Race
   predictions bracket LT2 only within the full 10K-to-half-marathon
   pace span; state that width — it sanity-checks gross errors, it
   does not confirm an estimate.

Windows are inclusive of today: "last 30 days" means today and the 29
days before it; "last 8 weeks" means the 56 days ending today.

## Classifying activities (do not guess from names)

`get-activities-by-date` with `activityType: "running"` also returns
treadmill runs. Inspect each activity's `activityType.typeKey`
(`running` vs `treadmill_running`); never trust the filter.

Drop junk before any count, volume, or selection, and report how many
you dropped: duration < 10 min, distance < 1 km, or average pace
slower than 12:00/km (aborted/walk entries). Drop any lap whose
duration is ≤ 0 or longer than the whole activity; use chart data
instead of that lap.

Classify intensity by data, in this order; the activity name is only a
way to find candidates, never the basis, and if name and data disagree
trust the data and say so:
1. `trainingEffectLabel`: RECOVERY / AEROBIC_BASE = low;
   TEMPO / LACTATE_THRESHOLD / VO2MAX / ANAEROBIC_CAPACITY = hard.
2. If the label is missing or unrecognised, use HR against stored max
   HR: hard = average HR ≥ 82% of max, or ≥ 10 min at/above 85% of
   max (from `hrTimeInZone_*` / `get-activity-hr-zones`); low =
   average HR < 78% of max and < 5 min at/above 85%.
3. Anything else is "mixed/unclassified" — report it as such; do not
   force it into low or hard to make shares sum to 100%.

These cut-offs are operational conventions for bookkeeping on the
user's data, not sourced physiology; classification inherits any error
in the stored max HR. "Longest run" = greatest distance among
non-junk runs in the window; state its date and whether it was
treadmill. "Representative session" = the most recent eligible
session of median-ish duration (30–75 min for easy), outdoor
preferred; a second one at least 7 days earlier. State which sessions
you picked and why.

Data-shape notes:

- Splits return both `lapDTOs` (workout-step laps) and `kmSplits`
  (per-km); use `kmSplits` for drift/per-km HR before reaching for
  chart data. A continuous block returns one `lapDTO` with
  whole-block average HR, not per-km or last-20-min values — never
  present a block average as a time-trial threshold estimate: it
  includes the HR ramp and understates steady-state HR by a few
  bpm. Use `kmSplits` for per-km HR, or `get-activity-chart-data`
  to compute the last-20-min average; a single `lapDTO` covering
  the whole run still cannot show within-block HR progression
  finer than 1 km — use `get-activity-chart-data` for that (e.g.
  last-20-min average HR of a threshold block).
- `get-heart-rate-zones` returns zone floors only; a zone's ceiling
  is the next zone's floor − 1 (Zone 5's ceiling is the max HR in
  use). An activity's own hr-zone boundaries can differ by 1 bpm from
  this config — use the activity's boundaries for that session and
  don't treat a 1 bpm difference as a settings change.
- Detail tools can fail on treadmill/indoor activities (splits
  failures observed). On failure, don't retry the same call or treat
  missing data as zero — use the activity summary or the next
  comparable outdoor run, and disclose the substitution.
- Max HR for the %-of-max ranges comes from `maxHeartRateUsed` in
  `get-heart-rate-zones`; `get-user-settings` has no max-HR field.
  Its provenance is not exposed — field-tested, observed,
  auto-detected, and age-predicted are indistinguishable in the
  payload. Present LT1/LT2 bpm ranges derived from percentages as
  conditional on the stored max, prefer cross-checks against held
  sessions (step 3) which don't depend on it, and ask the user how
  the stored max was set when the percentage range is load-bearing
  for a workout target.

Field-test options to offer, user chooses:

- **30-min time trial**: last-20-min average HR ≈ threshold HR.
  Validation SEE 8.0 bpm vs lab 4.0 mmol/L, n=27 (McGehee et al.
  2005). Effort instruction conflicts across sources: all-out even
  pace vs 90–95% vs 8/10. Show the variants.
- **Talk-test steps** for LT1: 3-min stages, speech turning
  uncomfortable ≈ LT1 (Foster et al. 2008; Bok et al. 2022). One
  source instead uses talk test to estimate LT2 — flag the conflict.
- **HR drift check**: 60 min steady, drift ~5% acceptable, >15 bpm
  investigate (coach source; heat changes the reading).

Give LT1/LT2 as ranges with the method named, never single bpm values
without provenance.

## Plan training around LT1/LT2

- Distribution: low intensity ≥70%, threshold-plus-high ≤30%, with
  pyramidal/polarized beating threshold-heavy in Campos et al. 2022
  (abstract only); videos round this to 80/20. At ~3 h/week, sources
  invert toward more intervals. Ask weekly hours first.
- Below LT1: easy volume. Between LT1 and LT2: marathon-pace/tempo
  work in the LT1-meaning systems. At/slightly below LT2: split
  sessions such as 6×6, 3×10, 5×8 min with 1-min rests, or continuous
  20–40 min (coach sources). Above LT2: VO2 work, see vo2-max skill.
- Norwegian lactate-guided doubles (4×/week at 2–4.5 mmol/L,
  150–180 km/week; Casado et al. 2023) are an elite model. Present as
  context, not a prescription; singles 2×/week is the scaled version
  in the sources.
- Progression example in sources: 8 weeks from 4×5 to 2×20 min.

Offer 2–3 concrete workout options matched to the user's LT estimates
and weekly hours. Only after the user chooses, create it with
`create-structured-workout` and optionally `schedule-workout`. Confirm
exact steps, targets, and date before creating anything.

## Output shape

Definitions with their disagreement, the user's LT1/LT2 ranges with
method and error, and what you could not verify. Include workout
options only when the user asked how to train; for a
find-my-thresholds question, offer field tests to narrow the estimate
instead. Detail and papers in references/claims.md.
