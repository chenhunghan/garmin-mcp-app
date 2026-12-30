---
name: training-frequency
description: Explain training dose and compute weekly frequency and duration options from Garmin data for the user to choose. Use when the user asks how many days a week to run or train, how long sessions should be, whether to add a day or lengthen sessions, how much weekly volume is enough, or whether doubles make sense. For what intensity counts as easy use zone-2; for threshold session design use lactate-threshold; for weekly review use training-review.
---

# Training frequency

How often and how much has no single agreed answer. Show the competing claims
with populations and methods, compute each against the user's real week, and
let the user choose. Never average claims away or silently pick one. Dose
only; session intensity belongs to zone-2 and lactate-threshold.

## Grounding rule

Every claim below traces to a paper or named source in references/claims.md.
Before answering, always read the Known gaps section of references/claims.md.
Read the relevant claims.md section whenever you cite a number, name a
conflict, or the user asks about dose, benefits, or a specific paper. If a
detail is still unclear after that, read the cited paper; if you cannot, say
so and mark the claim unverified. Never fill gaps from model memory or
present a number without its source. Presumed paper matches are labelled as
such.

Before recommending, ask or state as unknown: weekly hours available, training
age, goal, injury history, life stress. Claims condition on these. State the
five unknowns up front, compute options from the data anyway, and end with the
questions; do not withhold options pending answers.

## Frequency claims in conflict

- **San-Millán, frequency first** — Zone 2 once a week regresses, twice
  maintains, three times adapts, four ideal, five to six better still. Stated
  basis is laboratory surrogate observation (fat oxidation, lactate); no paper
  is cited for the ladder. One retelling says twice a week still slowly
  declines, conflicting with "maintains" — show both.
- **Mølmen et al. 2025** — meta-regression of intervention studies: higher
  frequency (6 > 4 > 2 sessions/week) was associated with larger mitochondrial
  and VO2 max gains, similar gains across intensities (+23–27%), initial
  fitness the main driver. Frequency was a covariate across studies, not an
  isolated trial variable; say so.
- **Training-age framework (coach rule, no paper)** — year 1: 1–3 days/week;
  years 1–3: 4–5 days; beyond 3 years and injury-free: explore 6+. Tendons and
  joints are claimed to adapt slower than fitness, so tissue sets the limit.
- **Beginner coach claims (no paper)** — 20–30 min, 3×/week for a month to
  feel a change; weight loss at least 2–3×/week. Elite frequencies (10–13
  sessions/week, Seiler 2010) are description, not prescription.

## Frequency versus duration

- **Spread it out** — at equal weekly volume, 4×60 min beats 1×4 h
  (San-Millán, no paper); 3×20 min beats 1×60 min in year 1 (coach rule).
  Spreading 40 km over 5 runs instead of 3 lowers per-session load; a long run
  is still claimed necessary for marathon training (coach source).
- **But sessions can be too short** — San-Millán targets 1–1.5 h per Zone 2
  session from a 20–40 min start; 20–30 min "moves the needle" but is not
  enough long term. Attia sets a 30-min floor (compress 4×15 into 2×30).
  Expert consensus prefers continuous Zone 2 ideally over 2 h (cycling panel,
  Sitko et al. 2025), yet its summary says short bouts also count.
- **Single-session spikes** — in a Garmin cohort of 5,205 runners over 18
  months, a session exceeding the longest run of the past 30 days by >10–30%
  had overuse-injury hazard ratio 1.64, and >100% had 2.28; week-to-week
  change showed no association and acute:chronic workload ratio a negative one
  (Schuster Brandt Frandsen et al. 2025, presumed match; observational,
  self-reported injury). This cuts against weekly-percentage progression rules
  and against treating watch ACWR as safety. Apply the spike check
  prospectively to the next planned long session, in distance; flagging past
  sessions retrospectively is description, not a rule the sources state.
- **Intensity can substitute for duration** — low-volume HIIT produced
  remodelling comparable to moderate continuous training at far lower time
  commitment (Gibala et al. 2012, review); per hour, sprint intervals were
  most efficient for mitochondrial gain (Mølmen et al. 2025). Counterweight
  from coach sources: cap HIIT around 2×/week, only after a base.

## Total volume and distribution depend on hours

- **High-volume pattern** — about 80% of sessions low intensity in elites
  (Seiler 2010; denominator is sessions, not time or days — name it). A
  systematic review of middle/long-distance runners puts low intensity at
  ≥70%, threshold-plus-high at ≤30%, pyramidal/polarized beating
  threshold-heavy (Campos et al. 2022, abstract only). 80/20 is a rounding.
- **Where extra volume goes** — across 119,452 marathoners' Strava data, the
  fastest group trained over 3× the volume of slower groups, almost all the
  extra at low intensity, medium and high intensity time roughly stable
  (Muniz-Pumares et al. 2025, presumed match; observational — how fast runners
  train, not proof copying them causes speed).
- **Low-volume inversion, disputed** — polarized 70–80% low intensity is said
  to assume 8–10+ h/week; at 3–6 h/week several coach sources prescribe 1–2
  Zone 2 sessions plus 2–3 short hard ones, and a narrative review in the
  general population says evidence does not support Zone 2 as the optimal
  intensity, especially at lower volumes (Storoschuk et al. 2025, abstract
  only). Attia instead applies roughly 80/20 even at 4–5 h/week over four
  sessions (no paper cited).
- **Hard-session frequency** — from one threshold session a week (older or
  injury-prone runners, coach source) to two (Norwegian singles, coach source)
  to four in elite doubles (Casado et al. 2023). One coach gate for doubles:
  at least 7 h/week for a year injury-free, mostly truly easy, redistribute
  before adding. Never two hard days in a row is a recurring coach rule, not a
  trial result.

## Compute the user's actual dose

Fetch:

Windows are inclusive of today: 'last 30 days' means today and the 29 days
before it; 'last 8 weeks' means the 56 days ending today. Report complete
Mon–Sun weeks separately from the current partial week where weekly totals
matter.

1. `get-activities-by-date` for the last 8 weeks — sessions and active days
  per week, durations, weekly hours and distance, longest session in the past
  30 days. Treadmill runs count fully toward sessions, hours, and distance —
  dose is dose — but state what share of the volume was indoor. Junk entries
  (rules below) count toward nothing. Flag dip/ramp weeks rather than
  averaging them in silently.
2. `get-progress-summary` (duration, distance) for the last 6 months only
  if the 8-week pattern is unclear (e.g. a ramp or dip dominates it).
3. `get-activity-hr-zones` for the most recent long, easy, and hard session
  in the 8-week window if shares matter; low/hard shares use the
  classification rules below, report the mixed/unclassified share too, and
  report time-based and session-based shares separately.
4. `get-training-status` and `get-training-readiness` for today,
  `get-sleep` for the last 14 nights, or `get-hrv` for the last 6 weeks, only
  as recovery context, with the ACWR caveat above. `show-training-week` or
  `get-calendar` for the plan.
5. `get-heart-rate-zones` for stored max HR (`maxHeartRateUsed`) — only
   needed if a session's `trainingEffectLabel` is missing or unrecognised
   and classification falls back to % of max.

Data-shape notes:

- `get-progress-summary` returns one aggregate row for the whole range, not
  weekly totals, with unlabeled units (distance appears to be centimetres,
  duration milliseconds — inferred, verify against a known activity before
  quoting). It cannot show a weekly pattern; for that, bucket
  `get-activities-by-date` yourself. It also counts non-running activities
  the running fetch hides.
- `get-activity-hr-zones` seconds exclude time below the Zone 1 floor, so
  they can sum far below the run's duration (488 s of 2,700 s seen). Compute
  the remainder (duration − Σ zone seconds), report it as below-Zone-1 time,
  and never renormalize zone seconds to 100% of the run.
- Activity hr-zone boundaries are floors for that session (ceiling = next
  floor − 1) and can differ by 1 bpm from the current config; use the
  session's own boundaries and don't infer the settings changed.
- `get-training-status` returns raw unshaped JSON including request URLs,
  headers, and IDs. Extract only `trainingStatusFeedbackPhrase` and
  `dailyAcuteChronicWorkloadRatio`; ignore and never quote the rest.
- Detail tools can fail on treadmill/indoor activities (hr-zones failures
  observed). On failure, don't retry the same call or treat missing data as
  zero — use the activity summary or the next comparable outdoor run, and
  disclose the substitution.
- If using `get-hrv` as context: status tracks the weekly average against
  the band, not last night alone, and the payload names no metric/unit —
  don't over-interpret single fields.
- `get-calendar` mixes completed activities with scheduled workouts, and a
  month query can return adjacent-month items. Filter to the dates you asked
  for and distinguish completed from scheduled by the item fields before
  counting anything as planned or done. The response echoes `month`
  0-indexed (a May request returns `"month":4`); that is the month you
  asked for, not an off-by-one error.

## Classifying activities (do not guess from names)

`get-activities-by-date` with `activityType: "running"` also returns
treadmill runs. Inspect each activity's `activityType.typeKey` (`running` vs
`treadmill_running`); never trust the filter.

Drop junk before any count, volume, or selection, and report how many you
dropped: duration < 10 min, distance < 1 km, or average pace slower than
12:00/km (aborted/walk entries). Drop any lap whose duration is ≤ 0 or longer
than the whole activity; use chart data instead of that lap.

Classify intensity by data, in this order; the activity name is only a way to
find candidates, never the basis, and if name and data disagree trust the
data and say so:
1. `trainingEffectLabel`: RECOVERY / AEROBIC_BASE = low; TEMPO /
   LACTATE_THRESHOLD / VO2MAX / ANAEROBIC_CAPACITY = hard.
2. If the label is missing or unrecognised, use HR against stored max HR:
   hard = average HR ≥ 82% of max, or ≥ 10 min at/above 85% of max (from
   `hrTimeInZone_*` / `get-activity-hr-zones`); low = average HR < 78% of max
   and < 5 min at/above 85%.
3. Anything else is "mixed/unclassified" — report it as such; do not force
   it into low or hard to make shares sum to 100%.

These cut-offs are operational conventions for bookkeeping on the user's
data, not sourced physiology; classification inherits any error in the stored
max HR. "Longest run" = greatest distance among non-junk runs in the window;
state its date and whether it was treadmill. "Representative session" = the
most recent eligible session of median-ish duration (30–75 min for easy),
outdoor preferred; a second one at least 7 days earlier. State which sessions
you picked and why.

## Offer options, user chooses

Compute each from the user's numbers, with source and cost:

1. **Add a day, same volume** — redistribute the current week over one more
  session for 3–4 weeks before adding volume (coach rule); the new day is
  easy, not hard. Redistribute by splitting the longest easy session or
  shaving each easy session equally; keep long run and hard session intact,
  total volume unchanged — show the before/after week.
2. **Lengthen existing sessions** — add 5–10 min every 2–3 weeks if
  progressing, hold or cut if not (coach rule); check any planned long session
  against the 30-day longest run and the spike data above.
3. **Swap, do not add** — at low weekly hours, replace a Zone 2 session with a
  short hard one (Storoschuk et al. 2025, coach sources), versus keeping an
  80/20 split (Attia).

Only after the user chooses and confirms exact days, durations, and targets,
create sessions with `create-structured-workout` and optionally
`schedule-workout`. Confirm before creating anything; never schedule on your
own inference.

## Output shape

The user's current dose, the conflicting claims bearing on it with populations
and methods, options computed from their week, one clear choice for the user,
and what you could not verify. Detail and papers in references/claims.md.