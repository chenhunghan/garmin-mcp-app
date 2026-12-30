---
name: cardiac-drift
description: Measure heart-rate drift and aerobic decoupling on the user's long or easy runs from Garmin splits and chart data, and interpret what the drift does and does not show about durability. Use when the user asks why heart rate rose at the same pace, whether a long run drifted too much, if easy runs are creeping into a higher zone, or whether durability is improving. For setting easy intensity use zone-2; for weekly review use training-review.
---

# Cardiac drift

Cardiac drift is heart rate rising slowly while external intensity
(pace or power) stays constant. The sources disagree on how much drift
is normal at easy intensity, and no source here gives a validated
decoupling percentage cutoff. Show the disagreement, compute drift
from the user's real runs, and let the user choose how to track it.
Never present one threshold as universal.

## Grounding rule

Every factual claim below traces to a paper or named source in
references/claims.md. Before answering, always read the Known gaps
section of references/claims.md. Read the relevant claims.md section
whenever you cite a number, name a conflict, or the user asks about
dose, benefits, or a specific paper. If a detail is still unclear
after that, read the cited paper; if you cannot, say so and mark the
claim unverified. Never fill gaps from model memory; known gaps are
listed at the end of references/claims.md. Any drift or
decoupling percentage you report must carry its source, or be labelled
as arithmetic on the user's data with no sourced cutoff.

## What the sources say — and where they conflict

- **Expert consensus (Sitko et al. 2025, cycling panel)**: just below
  LT1/VT1, HR and lactate are expected steady for roughly 1–3 h;
  their table shows HR drifting up slowly only at the next intensity
  up. They name mental/physical fatigue, dehydration, and glycogen
  depletion as causes of cardiac drift and decoupling between external
  load and RPE on long sessions. If drift pushes HR/RPE up
  disproportionately, hold HR/RPE in zone and reduce pace/power;
  splitting the session is another option they list.
- **Coach source, no paper cited**: drift is normal, not a heart
  problem; three causes given are dehydration (plasma volume falls,
  stroke volume falls), rising body temperature (blood diverted to
  skin), and muscle fatigue (less efficient fibres recruited). Same
  source: about 5% (5–10 bpm) over 60 min easy is acceptable for a
  trained runner, 10–15 bpm means a worse day or slightly too hard,
  over 15 bpm deserves attention. These numbers conflict with the
  consensus expectation of steady HR below LT1 — present both, do not
  average them.
- **Heat changes the reading** (coach source): at 30 °C, 10–15 bpm
  over 60 min in Zone 2 can be reasonable; slow down to hold the HR
  target rather than forcing pace. Compare drift only within similar
  season/temperature, or same season year to year.
- **Feel can mislead** (coach source): feeling easy while drifting
  over 15 bpm within 30 min is presented as a sign of mild
  dehydration or poor sleep/recovery. Counterweight from the same
  sources: RPE is a legitimate intensity signal alongside HR
  (Sitko et al. 2025), so report both rather than declaring one true.
- **Durability** is used loosely in the sources: smaller power/pace
  decline after a given effort, or lower HR/RPE at the same external
  load (Sitko et al. 2025); holding efficiency late in a marathon,
  built by easy long runs and strength work (coach source, no paper);
  one of six systems to train, not built by easy running alone
  (coach source, no paper). Elite context only: VO2 max itself falls
  during long races and specific training aims to minimise the fall
  (Bu, elite coach observation, mostly unpublished). Do not turn any
  of these into a single durability score.

## Measure it from Garmin data

Fetch:

1. `get-activities-by-date` for the last 4 weeks — the most recent
   outdoor low-classified run of 45–75 min (classification rules
   below). For a trend, take up to three comparable runs (same route
   and duration class) from the last 12 weeks, roughly one per month.
   If none falls in the window, extend it and say so rather than
   measuring an unsuitable run. Exclude treadmill runs: belt pace is
   not measured pace, and detail tools may fail on indoor activities.
   If the user asks about a specific long run, use it, but say when it
   is not steady enough for the protocol below instead of silently
   substituting another run.
2. `get-activity-splits` — returns both `lapDTOs` (workout-step
   laps) and `kmSplits` (per-km); use `kmSplits` for drift/per-km
   HR before reaching for chart data. A single `lapDTO` covering
   the whole run still cannot show within-block HR progression
   finer than 1 km — use `get-activity-chart-data` for that (e.g.
   last-20-min average HR of a threshold block). Discard laps with
   impossible duration/distance vs the activity total (a
   4,294,967 s lap has been seen).
3. `get-activity-chart-data` — HR, pace, cadence, elevation time
   series (downsampled); use this for windowed averages and to check
   terrain, stops, and surges before calling anything drift.
4. `get-activity-weather` — temperature context for the confounders
   above. `get-activity-hr-zones` — time in zone, which the coach
   source prefers over average HR for judging how much of an "easy"
   run actually sat in the next zone up.
5. `get-heart-rate-zones` for stored max HR (`maxHeartRateUsed`) —
   only needed if a session's `trainingEffectLabel` is missing or
   unrecognised and classification falls back to % of max.

Windows are inclusive of today: "last 30 days" means today and the 29
days before it; "last 8 weeks" means the 56 days ending today.

Data-shape notes:

- `get-activity-hr-zones` seconds exclude time below the Zone 1 floor,
  so they can sum far below the run's duration (488 s of 2,700 s
  seen). Compute the remainder (duration − Σ zone seconds), report it
  as below-Zone-1 time, and never renormalize zone seconds to 100% of
  the run.
- Activity hr-zone boundaries are floors for that session (ceiling =
  next floor − 1) and can differ by 1 bpm from the current config;
  use the session's own boundaries and don't infer the settings
  changed.
- `get-activity-weather` temperature/wind values carry no units in the
  payload — do not assume °C/°F or km/h; report them as unitless or
  omit the numbers unless units are confirmed. Unitless weather
  values can still be compared as raw numbers between runs from the
  same device (difference in raw units), but never converted to °C
  claims. Temperature fields on
  the activity/chart payloads are device/wrist temperature, not
  ambient; never use them for the heat confounder.
- Detail tools can fail on treadmill/indoor activities
  (splits/weather/hr-zones/chart-data failures observed, chart-data
  returning 403). On failure, don't retry the same call or treat
  missing data as zero — use the activity summary or the next
  comparable outdoor run, and disclose the substitution.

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
in the stored max HR. "Longest run" = greatest distance among non-junk
runs in the window; state its date and whether it was treadmill.
"Representative session" = the most recent eligible session of
median-ish duration (30–75 min for easy), outdoor preferred; a second
one at least 7 days earlier. State which sessions you picked and why.

Compute and show the method, user chooses which to track. When
averaging chart samples, use time-weighted averaging — weight each
sample by the time interval it represents, not a simple mean of
samples:

- **Bpm drift (coach protocol)**: average HR at minutes 5–15 vs the
  last 10 min of a steady 45–60 min Zone 2 run; the difference is
  the drift. Same route, pace, temperature, and hydration for
  comparisons; monthly trend, shrinking drift read as aerobic
  progress (coach claim, no paper). For runs longer than 60 min,
  the primary windows remain minutes 5–15 vs the final 10 min;
  first-vs-last-30 min is only secondary, starting after warm-up
  and excluding stops and any fast finish — and say which you did;
  do not apply the 45–60 min band to a long run directly.
- **Percentage drift**: the same windows as a percentage HR change,
  and/or pace-to-HR ratio in each half. The halves exclude the
  first 15 min: split the remaining time into two halves.
  Percentage drift means
  (second-half speed/HR ÷ first-half speed/HR − 1) × 100; negative
  means efficiency fell. State the formula with the number. This is
  arithmetic on the user's data. No source here validates a cutoff
  percentage, so never label a value good or bad against an
  unsourced number.
- **Pace fade at clamped HR**: if the user held HR steady, report how
  much pace fell instead; the consensus source treats reducing
  external load to hold HR/RPE as the correct response, so pace fade
  is the same phenomenon seen from the other side.

Judge steadiness on window-average speed change: call a run steady
only if window-average speed changes by no more than ~±3% between
the compared windows, with no stops; otherwise report the numbers as
non-steady and do not interpret them as drift. (±3% is a proposed
operational bound, not sourced — label it as such.)

Before interpreting, check confounders visible in the data: hills or
wind (elevation/pace variation), stops and surges, heat
(`get-activity-weather`), and what the user reports about fueling,
hydration, sleep, and prior-day fatigue. Fueling claims in the
sources are elite-level or hydration-focused; see
references/claims.md and do not prescribe doses from them.

## Interpret, with options

- One run's drift is a snapshot of that day's state (heat, hydration,
  sleep, fatigue), not a fitness verdict. Trend across comparable
  runs is the interpretable signal. Comparable means same route or
  terrain, similar duration, similar temperature — within ~5 °C
  where units are confirmed, or a similarly small difference in raw
  units between runs from the same device where they are not, never
  converted to a °C claim — and no stops in either; trend only
  across runs meeting that bar.
- If easy runs repeatedly drift into the next zone, offer options and
  let the user choose: start slower / clamp HR and accept pace fade
  (consensus and coach sources agree on slowing), split the session
  (consensus option), or re-check whether the easy ceiling itself is
  set right — that question belongs to zone-2.
- Shrinking drift at the same pace and conditions is presented by
  the coach source as progress; the consensus source's durability
  markers are smaller output decline after effort and lower HR/RPE
  at the same load. Present both framings.

## Output shape

The computed drift with its method and windows, the confounders
checked, how the value sits against each source's expectation
(named, conflicting), and what you could not verify. Detail and
papers in references/claims.md.
