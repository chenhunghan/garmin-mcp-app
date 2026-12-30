---
name: vo2-max
description: Explain VO2 max, read the user's Garmin VO2 max trend honestly, and present training options that move it. Use when the user asks about VO2 max, why their Garmin number changed, how to improve it, or how it relates to race performance. For race-time prediction use race-readiness; for threshold work use lactate-threshold.
---

# VO2 max

Garmin's number is an estimate, not a lab measurement and not VDOT.
Explain what it can and cannot say, read trends not single values, and
present training options with their conflicting evidence. Let the user
choose.

## Grounding rule

Every factual claim below traces to a paper or named source in
references/claims.md. Before answering, always read the 'Garmin estimate and VDOT — gaps'
section of references/claims.md. Read the relevant claims.md section
whenever you cite a number, name a conflict, or the user asks about
dose, benefits, or a specific paper. If a detail is still unclear
after that, read the cited paper; if you cannot, say so and mark the
claim unverified. Never fill gaps from model memory.

## What it is, and what the watch number is

- VO2 max is the maximum oxygen consumed in one minute, the ceiling of
  the oxygen cascade (Gibala & MacInnis 2022, abstract only). It is
  mode-dependent: running reads higher than cycling, cycling higher
  than swimming; field tests can read higher than lab step tests
  (Bu, via Attia). Protocol, feeding, hydration, sleep, and time of
  day move the result; even breathing restriction can inflate it.
- Relative values (ml/kg/min) rise with weight loss alone. Absolute
  values (L/min) tell a different story: one elite example held
  ~72.3 ml/kg/min while lactate at 5 W/kg fell from 5 to 1.7 mmol/L —
  performance improved with VO2 max static.
- **Garmin accuracy is a gap in the sources**: no validation error or
  bias figure exists in these sources. Do not invent
  one. Garmin's own note says too-low intensity is insufficient to
  compute VO2 max and varied intensities let the watch self-correct.
- **VDOT is also a gap**: not covered by these sources. Do not convert
  Garmin VO2 max to VDOT or race pace from memory; use race-readiness
  for prediction questions.

## Read the trend

Fetch `get-vo2-max` and `get-activities-by-date` over the same last
8 weeks, plus `get-user-settings` for weight, and
`get-heart-rate-zones` + `get-resting-heart-rate` over the last 30
days if you will convert the %-of-max / %HRR anchors below to bpm,
or `get-heart-rate-zones` alone for stored max HR
(`maxHeartRateUsed`) if a session's `trainingEffectLabel` is
missing or unrecognised and classification falls back to % of max.
If fewer than four VO2 readings fall in that window, extend both to
12 weeks and say so. Windows are inclusive of today: 'last 30 days'
means today and the 29 days before it; 'last 8 weeks' means the 56
days ending today.

Data-shape notes:

- `get-vo2-max` rows carry both a precise and a rounded value; trend
  the precise value and report precise start/end. A rounded flip
  (47→46) can be a <1.0 drift crossing a rounding boundary, not a
  drop. The same precise value can round either way across days
  (precise 46.5 displayed as both 47 and 46 on consecutive days).
- `get-vo2-max` rows carry a heat-acclimation percentage; no source
  here says whether it affects the estimate — report it descriptively
  if it changed, never use it to explain a VO2 move.
- `get-user-settings` weight is current-only and unitless in the
  payload (a value like 84099 is grams — convert only when the
  magnitude makes that unambiguous). It cannot show weight change;
  ask the user, or mark the weight confounder unverified.
- Max HR is `maxHeartRateUsed` in the zones payload (settings has no
  max-HR field) and its provenance is not exposed — measured,
  auto-detected, and age-predicted look identical. Give bpm targets
  as conditional on the stored value, or present percentages only and
  say why; ask how the stored max was set before prescribing bpm
  targets for maximal intervals.

- Single-point changes are noise; judge direction over 6+ weeks.
- Ask whether weight changed before crediting fitness for a
  relative-value rise; the settings payload cannot answer this.
- Check intensity mix with the classification rules below: count
  VO2MAX-labelled sessions separately from other hard-classified
  sessions. A block can have several hard sessions yet zero
  VO2MAX-type work — that is the starvation pattern to flag, since
  threshold/tempo work does not by itself prove the estimate had
  high-end data. Treadmill sessions count toward training volume but
  do not assume they fed the VO2 max estimate; check whether readings
  actually updated on those dates before crediting them.
- Context values from sources, not norms: Attia 52–53 ml/kg/min
  described as top ~2.5–2.7% of his age group; San-Millán 51–52 at
  age 50 vs 76.7 peak. No age/sex normative table exists in the
  sources; do not supply one from memory.
- Trainability: untrained people can gain ~50% in months (20→30
  example, San-Millán); trained athletes plateau while threshold
  keeps improving. Six-plus weeks of training raises VO2 max via
  cardiac output/blood volume, mechanism link unproven
  (Gibala & MacInnis 2022).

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

## Training that moves it — options in conflict

Present as options with dose and evidence, user chooses:

- **Norwegian 4×4**: 4 min at max sustainable intensity + 3 min
  recovery ×4, called most effective and very painful (Gibala via
  coach source). Variants conflict: +4 min recovery ×4–6 (Attia's
  patient version), anchors 77–95% max HR vs 88–95% HRR.
- **HIIT generally**: bouts 20 s–5 min, work:rest ~1:1, vigorous
  77–95% max HR (Gibala et al. 2012; ACSM range via coach source).
  Prescription in sources: 2×/week, 20–30 min, after ≥3 months base.
  The 8-week fetch above cannot verify the ≥3-month base; either
  widen the activity window to 3+ months or ask the user, and say
  which you did.
- **Sweet spot 3–8 min reps** (Attia): 4 on / 4 off, start ~105% of
  target watts, positive split ≤10%. Prescribed in watts in the
  source (cycling); no running pace or HR equivalent exists in the
  sources — present it as such and do not convert.
- **Zone 2 contribution disputed**: small VO2 max gain, main effect is
  LT1 right-shift (Sitko et al. 2025); San-Millán argues Zone 2 is
  the mitochondrial base; Storoschuk et al. 2025 and Mølmen et al.
  2025 dispute uniqueness. See zone-2 skill.
- Distribution guardrails in sources: high intensity capped around
  ≤25–30% of training; at ~3 h/week Zone2:HIIT between 3:1 and 2:1.

Only after the user chooses a workout, create it with
`create-structured-workout` and optionally `schedule-workout`,
confirming steps, targets, and date first.

## Health claims, honestly

Include this only when the user asks about health, longevity, or why
the number matters; otherwise omit it rather than leading with it.

Sources call VO2 max a strong longevity predictor, but the quantified
claims are weak: Attia's ~5× lower risk vs bottom 25% is explicitly
unsourced, with outcome undefined; another source
calls it the single most accurate lifespan predictor with no number
or paper. Present these as unquantified claims, not facts. No
per-MET hazard figure exists in the sources.

## Output shape

What the number is and is not, the user's trend with confounders
checked, training options with evidence conflicts, and what you could
not verify. Detail and papers in references/claims.md.
