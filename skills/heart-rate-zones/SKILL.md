---
name: heart-rate-zones
description: Measure or estimate max and resting heart rate and configure Garmin heart-rate zones by percent of max HR, heart-rate reserve, percent of lactate-threshold HR, or talk test, computing each option from the user's real data for the user to choose. Use when the user asks how to test max HR, what their resting HR should be, which zone method to use, or how to set zones on their Garmin watch. For what Zone 2 is physiologically and its dose use zone-2; for LT1 and LT2 training use lactate-threshold.
---

# Heart-rate zones

This skill covers measuring the anchors (max HR, resting HR,
lactate-threshold HR) and configuring zones from them. What Zone 2 is
physiologically and its dose belongs to zone-2. Methods conflict in the
sources; show the disagreement with its source, compute each option
from this user's numbers, and let the user choose. Never silently pick
or average methods away.

## Grounding rule

Every factual claim below traces to a paper or named source in
references/claims.md. Before answering, always read the Known gaps
section of references/claims.md. Read the relevant claims.md section
whenever you cite a number, name a conflict, or the user asks about
dose, benefits, or a specific paper. If a detail is still unclear after
that, read the cited paper; if you cannot, say so and mark the claim
unverified. Never fill gaps from model memory; known gaps are listed at
the end of references/claims.md.

## Read the current setup first

Fetch `get-heart-rate-zones` (zones per sport and basis),
`get-resting-heart-rate` over the last 30 days, `get-user-settings`
(age, weight, threshold values — it has no max-HR field), and
`get-lactate-threshold` (Garmin's estimate from HR and pace, not a
lactate measurement; vendor). Add `get-heart-rates` for the last 14
days (the tool's maximum range) only to verify the highest HR
actually reached against the stored max; walk back in further 14-day
chunks only for a specific older hard effort the user names, and say
if no hard effort in the window could have tested it. These tools
read only; no tool here writes zones or anchors to the watch. The
user enters chosen values manually. Say so plainly. Windows are
inclusive of today: 'last 30 days' means today and the 29 days before
it; 'last 8 weeks' means the 56 days ending today.

If `hearRate` (spelled that way in the payload) is 0 or absent —
likewise `lactateThresholdHeartRate: 0` with
`thresholdHeartRateAutoDetected: false` in settings — Garmin has no
threshold estimate. Say so plainly, never compute percentages of 0,
and treat the %LTHR method below as unavailable until a 30 min time
trial or auto-detection supplies an anchor.

The stored max HR is `maxHeartRateUsed` in the zones payload. Nothing
in any payload says whether it was field-tested, observed in a race,
auto-detected, or left at an age-formula placeholder — provenance is
not exposed, and there is no auto-detect flag for max HR (unlike
resting HR and threshold). If the stored value sits within a few bpm
of 220 − age, treat placeholder as a live possibility. Present every
%max and %HRR result as conditional on the stored value, and ask the
user how it was set — tested, observed, auto-detected, or never
touched — before recommending a field test or new zone values. Do not
block on the answer: show the conditional numbers first, ask
alongside.

`get-heart-rate-zones` returns zone floors only; a zone's ceiling is
the next zone's floor − 1 (Zone 5's ceiling is the max HR in use). An
activity's own hr-zone boundaries can differ by 1 bpm from this
config — use the activity's boundaries for that session and don't
treat a 1 bpm difference as a settings change, including when
re-reading to confirm a manual entry.

## Max HR — formula, observed peak, or field test

- **Age formulas** (coach/textbook source, no paper named): 220 − age,
  called large-error; 208 − 0.7 × age, called more accurate;
  216.6 − 0.84 × age for ages 4–34. Other sources reject 220 − age as
  sole basis, allowing it only as a placeholder. No bpm error figure
  exists in the sources; do not supply one. Omit any formula whose
  stated age range excludes the user; do not compute it for
  completeness.
- **Highest observed HR** from races or intervals is a floor, not
  proof of max. One coach source warns most runners never truly test
  max HR, so every zone inherits the error.
- **Field tests**, user chooses: progressive track intervals (800 m
  reps accelerating, 400 m jog recoveries, until failure; final rep's
  10–15 s average HR; coach source); a 5 km race effort; treadmill;
  intervals after a 10 min warm-up. The one 5 km attempt in the
  sources failed at 2 km the day after a race, HR unable to rise.
  Garmin max-HR auto-detection is a vendor option. Whether
  auto-detection produced the currently stored value cannot be read
  from the tools; only the user can say.

Confounders: fatigue and low glycogen suppress achievable HR (Tour
example 195 bpm week one, 170 final week; San-Millán); beta blockers
lower HR at the same power (Attia self-experiment); chest strap beats
wrist optical beats manual pulse (coach source); HR lags intensity
changes by a time constant around 1 min (Hunt et al. 2015).

## Safety screening before any maximal test

A max-HR field test is a maximal effort. Before recommending one, ask
about cardiovascular conditions, symptoms, HR-affecting medication,
and recent hard training. Grounded cautions: one source limits its
testing guidance to healthy adults, cardiovascular problems only
under doctor or coach supervision; another says no ultra-hard session
the day after a race or hard workout. If the user reports a condition
or medication, do not prescribe the test; suggest medical guidance
and offer formula, observed-peak, or talk-test routes. No screening
questionnaire exists in the sources; do not invent one. When no user
is present to answer (one-shot report), present the field test
conditionally, with the screening questions listed as preconditions;
never present it as cleared to do.

## Resting HR

Material is thin. Sources use Garmin's resting-HR average, updated
while worn sleeping (coach walkthrough), and treat a morning value
well above the user's norm (example 50 rising to 65 bpm) as a fatigue
signal (San-Millán). No measurement protocol exists in the sources;
say so. Use the last 30 days and show how zone results move across that
range. Headline the value the watch currently uses; show the
sensitivity across the range alongside.

## Zone methods — compute each in bpm, user chooses

Round computed boundaries to the nearest bpm; a 1 bpm difference from
the watch's stored floors is rounding, not a different method.

1. **% max HR** — Garmin default Zone 1 at 50–60%, Zone 5 at 90–100%
   (vendor). Zone 2 conflicts: 60–70% (defaults, several coaches) vs
   70–80%, table 67–82% (Sitko et al. 2025 consensus). Fixed
   percentages are weak: LT1 at 60–90% of max across 100 people
   (Iannetta et al. 2020, cycling); "little merit" (Jamnick et al.
   2020 review).
2. **% heart-rate reserve** — target = (max − resting) × % + resting.
   Coach sources claim better individualisation; no paper in the
   sources tests that. Daniels EMTIR in %HRR: easy 59–74, marathon
   74–84, threshold 84–88, interval 88–95, repetition 95–100 (coach
   source). Numbering trap: EMTIR easy is Garmin Zone 1, not Zone 2.
   Under 74% HRR called safe aerobic (coach claim, label it).
3. **% lactate-threshold HR** — a Garmin zone basis (vendor), but no
   complete %LTHR five-zone table exists in the sources; do not
   present one as sourced. Fragments only: Zone 2 at 80–90% of
   threshold HR (coach, no paper); upper zones at 88–105% of a 30 min
   test threshold (coach system). Anchor from Garmin's estimate or a
   30 min time trial, SEE 8.0 bpm vs lab criterion, n=27 (McGehee
   et al. 2005). With no anchor, present the fragments as unusable for
   this user today and compute % max HR, % HRR, and talk test instead.
4. **Talk test** — 3 min stages, same ~30-word passage; speech
   turning slightly uncomfortable tracks the first threshold (Foster
   et al. 2008; Bok et al. 2022); that HR is a ceiling, not a target.
   Calibration conflicts: comfortable conversation as Zone 2 (several
   coaches) vs easy chat as Zone 1, strained-but-sustainable as the
   Zone 2 upper edge (San-Millán).
5. **MAF 180 − age** — beginner ceiling (coach sources), criticised in
   the same sources for ignoring individual differences.

## Garmin setup walkthrough

Four zone bases on the watch: bpm, %Max HR, %HRR, %LTHR (vendor).
Vendor choice guidance: %Max HR if max is known and occasionally
tested, %HRR if resting and max are routinely measured, %LTHR if
threshold is regularly tested — %LTHR needs an actual threshold
anchor; with none on file it is not yet a usable basis. Enabling
auto-detection for max HR and LTHR is the user's choice; or enter
tested values and disable auto-detection for that value. Percentages and bpm are manually editable; unreasonable
percentages distort training-effect tracking (vendor). Manual bpm
entry runs Zone 5 downward (coach walkthrough). Sport-specific zone
sets override the general set; remove unless deliberately wanted
(coach walkthrough). Detail in references/claims.md. After the user
enters values, re-read `get-heart-rate-zones` to confirm.

## Output shape

Current setup, anchor options with safety screening, each computable
method computed in bpm, talk test presented as a protocol to run and
MAF as a single ceiling, neither forced into a zone table, with
source and conflicts, one clear choice for the user, and what could
not be verified. If the current setup already equals one of the
methods, say so explicitly and frame the choice as keep versus
switch; do not present the matching method as a change. Papers in
references/claims.md.
