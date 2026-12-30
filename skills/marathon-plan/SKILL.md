---
name: marathon-plan
description: Lay out marathon plan structures and phases from the available sources, compute what each means from the user's Garmin volume, long run, and race date, and let the user choose before scheduling anything. Use when the user asks how to structure marathon training, how phases or the long run should progress, when to peak or taper, or to build a plan toward a race. For threshold workout design use lactate-threshold; for days per week use training-frequency; for goal-time checks and race fueling math use race-readiness.
---

# Marathon plan

This topic has the weakest research grounding of the running skills: only
one source is a marathon plan as such, a coach interview citing no paper;
the rest is adjacent coach material plus a few papers. Say that plainly,
present structures as competing options, and let the user choose. Never
present one structure, phase length, or weekly volume as settled.

## Grounding rule

Every factual claim below traces to a paper or named coach source in
references/claims.md. Coach opinion is labelled coach opinion and has no
paper behind it; do not upgrade it. Before answering, always read the Known
gaps section of references/claims.md. Read the relevant claims.md section
whenever you cite a number, name a conflict, or the user asks about dose,
benefits, or a specific paper. If a detail is still unclear after that, read
the cited paper; if you cannot, say so and mark the claim unverified. Never
fill gaps from model memory — no
generic plan lengths, peak long runs, taper percentages, or carb targets
that the sources do not state. Known gaps are listed at the end of
references/claims.md.

## Start from the user's data, not a template

Ask for the race date and goal if unknown; do not assume either. If the user
cannot be asked, present structures goal-agnostically and mark every place
where finish-versus-time would change the recommendation, rather than silently
assuming either. Windows are inclusive of today: 'last 30 days' means
today and the 29 days before it; 'last 8 weeks' means the 56 days
ending today. Then fetch:

1. `get-activities-by-date` for the last 8 weeks — current weekly volume,
  sessions per week, longest run, and longest run in the last 30 days (needed
  for the progression check below). Report complete Mon–Sun weeks
  separately from the current partial week where weekly totals matter.
  Flag any week that looks like a dip or ramp rather than averaging it
  in silently. Treadmill volume counts toward weekly
  volume and sessions. The longest run for the progression check is by
  distance among non-junk runs; if it was treadmill, say so — it proves
  duration tolerance, not terrain durability. Junk entries are excluded from
  volume (rules below).
2. `get-training-plans` and `get-goals` (call it with status active and
   future), plus `get-calendar` for the current month and the race month —
   an existing plan or race event the new structure must fit around.
3. `get-lactate-threshold` and `get-race-predictions` only as anchors; what
  they imply for goal time belongs to race-readiness. If `hearRate` (spelled
  that way in the payload) is 0 or absent, there is no LT anchor — say so in
  the starting point, never quote 0, and build from volume, long run, and race
  predictions alone.
4. `get-heart-rate-zones` for stored max HR (`maxHeartRateUsed`) — only
   needed if a session's `trainingEffectLabel` is missing or
   unrecognised and classification falls back to % of max.

Data-shape notes:

- `get-calendar` mixes completed activities with scheduled workouts, and a
  month query can return adjacent-month items. Filter to the dates you asked
  for and distinguish completed from scheduled by the item fields before
  counting anything as planned or done. The response echoes `month`
  0-indexed (a May request returns `"month":4`); that is the month you
  asked for, not an off-by-one error.
- `get-activity-hr-zones` seconds exclude time below the Zone 1 floor, so
  they can sum far below the run's duration (488 s of 2,700 s seen).
  Compute the remainder (duration − Σ zone seconds), report it as
  below-Zone-1 time, and never renormalize zone seconds to 100% of the run.
- Activity hr-zone boundaries are floors for that session (ceiling = next
  floor − 1) and can differ by 1 bpm from the current config; use the
  session's own boundaries and don't infer the settings changed.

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

State the user's starting point back before proposing anything.

## Structures in conflict — user chooses

Present these with source and implication; do not silently pick. Coach
identities as far as the sources give them: Coach Jerry (NID running group;
beginner-marathon interview, no paper) · Bu (elite-triathlon coach, no
paper) · Magness, Hancock, Rossner (coach sources; no further identity in the
sources — if asked who they are, say so, do not supply a biography from
memory).

- **Beginner build, coach opinion, no paper** (Coach Jerry, NID): at least 4
  months of regular training as a bare minimum, framed inside a 6-month
  plan. Month 1 is talkable aerobic time only; month 2 adds intervals and
  strength work. Peak volume lands about 6 weeks before the race, then
  volume drops while intensity is held or slightly raised. Implication: long
  runway, intensity late, and the only taper shape in the sources — with no
  taper length or volume percentage stated.
- **Threshold first, then specific, coach opinion, no paper named for the
  sequencing** (Magness): early work near or just below threshold to push it
  up, then slower marathon-specific steady running, with alternations
  bridging marathon pace and faster in the middle-to-late phase.
  Implication: the reverse emphasis order from the beginner build; aimed at
  runners who already have a base.
- **Repeat one boring block, coach opinion, no paper** (Hancock): the same
  controlled threshold session extended weekly across an 8-week block, with
  reduced weeks inside it, then retest and repeat. Workout design itself
  belongs to lactate-threshold; here it is a claim about plan shape —
  repetition over variety.
- **Rotate every stimulus, coach opinion, no paper** (Rossner): each workout
  type touched at least once every 10–14 days, on the argument that all-easy
  volume leaves systems untrained. Directly conflicts with the boring-block
  claim; show both.

## Distribution and volume — what the papers do and do not say

- In 119,452 marathoners' final 16 weeks, faster groups did similar moderate
  and hard time and much more low-intensity time; pyramidal distribution was
  most common (Muniz-Pumares et al. 2025). Observational: it shows how fast
  runners trained, not that copying it makes a given user faster.
- A systematic review in middle- and long-distance runners supports at least
  70% low intensity and at most 30% threshold plus high intensity (Campos et
  al. 2022, abstract only). The sources do not state the denominator (time,
  sessions, or distance); name the one you use and do not compare it against
  a differently-based figure. Classify the user's current split from
  label-classified session time over all non-junk sessions in the window
  (low vs hard per the classification rules above; denominator: total
  non-junk session time in the window, mixed/unclassified shown
  separately), and say that is what you did. Representative-session
  time-in-zone is only a qualitative cross-check.
- Counterpoint: at low volumes, a narrative review does not support Zone 2
  as optimal and favours higher intensities for cardiometabolic health in
  the general population (Storoschuk et al. 2025, abstract only) — a health
  outcome, not marathon performance; name that difference.
- No source gives an amateur weekly-kilometre target. Elite figures in the
  sources are context only. Do not supply a target from memory; work from
  the user's current volume.

## Long-run and load progression

- No source states a peak long-run distance or duration. Say so; do not fill
  it in. Coach sources only say to lengthen the long run gradually (Jerry)
  and disagree on its content: purely easy time on feet, with fast finishes
  turning it into a second quality session (Hancock), versus long steady
  runs and alternations as the marathon-specific work (Magness).
- The one paper here: a single session more than 10% longer than the longest
  run of the prior 30 days was associated with higher overuse-injury rates,
  while week-to-week change and acute-chronic workload ratio showed no or
  inverse association (Schuster Brandt Frandsen et al. 2025). Compute that
  ceiling from the user's last 30 days and show it. It is an association in
  one cohort, not a proven safe limit, and it cuts against weekly-percentage
  rules. Check already-scheduled long runs against the single-session
  ceiling too, not only future planned ones.
- Coach progression rules conflict with each other and sit beside that
  paper, not above it: reassess every 2–3 weeks and add 5–10 minutes only if
  the same session got easier (Jerry); extend the same session weekly with
  planned reduced weeks (Hancock). Detail in references/claims.md.

## Fueling practice inside the plan

Sources support practising fueling, not an amateur dose. Elite triathletes
in one coach account sustain about 160 g/h where about 60 g/h was once a
ceiling, gut absorption described as highly trainable; no paper cited, dose
not transferable (Bu, coach opinion). Beginner guidance is timing only: eat
1–1.5 h before, carbohydrate and protein within 30 min after (Jerry, coach
opinion). Race-day fueling math belongs to race-readiness.

## Build only after the user chooses

Once the user picks a structure, compute it from their numbers: weeks to
race, where the peak falls under that structure, current volume split by the
chosen distribution, and the long-run ceiling above. Show the arithmetic and
every assumption. Create or schedule workouts with
`create-structured-workout` and `schedule-workout` only after the user
confirms the exact block, sessions, and dates. Days-per-week decisions
belong to training-frequency; if the chosen structure implies a frequency
change, surface it rather than deciding it here.

## Output shape

The user's starting point, the structures in conflict with their sources and
evidence labels, what each would mean in the user's numbers, one clear
choice for the user to make, and what the sources do not cover. Detail and
papers in references/claims.md.
