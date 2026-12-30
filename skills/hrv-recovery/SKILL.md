---
name: hrv-recovery
description: Explain what HRV measures, interpret Garmin HRV against the user's own baseline, and present downgrade options where sources disagree. Use when the user asks what HRV or rMSSD means, why HRV is high or low, whether a single night or a trend matters, or how HRV should change training. For this morning's go or rest call use recovery-check; for easy intensity use zone-2; for VO2 max use vo2-max.
---

# HRV and recovery

HRV is a contested recovery signal in these sources, not a settled readiness
verdict. Show the disagreement with its sources, compute the user's numbers
against their own baseline, and let the user choose how much weight to give
it. Never average the stances away or silently pick one.

## Grounding rule

Every factual claim below traces to a paper or named source in
references/claims.md. Before answering, always read the Known gaps section of
references/claims.md. Read the relevant claims.md section whenever you cite a
number, name a conflict, or the user asks about dose, benefits, or a specific
paper. If a detail is still unclear after that, read the cited paper; if you
cannot, say so and mark the claim unverified. Never fill gaps from model
memory and never present a number without its source; known gaps are listed
at the end of references/claims.md.

## What the number is — and is not

- HRV is variation in the interval between consecutive heartbeats, on the
  order of tens of milliseconds at rest (Shaffer & Ginsberg 2017). It is not
  heart rate, and one coach source uses "variability" differently, for day-to-day deviation of resting or exercise heart rate from normal. Name which
  meaning is in play.
- Metrics are not interchangeable. Clinical 24-hour SDNN, sleep rMSSD from a
  watch, a random daytime SDNN, and a 5-minute morning chest-strap reading are
  different measurements; 24-hour, short-term (~5 min), and ultra-short-term
  (<5 min) norms must not be swapped (Shaffer & Ginsberg 2017). The 24-hour
  SDNN bands one source quotes (<50, 50–100, >100 ms) do not apply to a Garmin
  sleep value.
- Cross-device comparison is meaningless in the coach sources: optical PPG,
  different algorithms, some vendors rescale to 0–100. Accuracy support is
  anecdotal only — one author's Garmin–Polar H10 correlation about 0.7
  (n=1, no paper), another's unnumbered "close to a chest strap".
- Higher is not simply better. One line of sources treats higher and more
  stable HRV, trending up inside the baseline band, as the goal. The same
  sources warn a high value can mean rebound after stress or illness, and
  Shaffer & Ginsberg 2017 note pathological conduction abnormalities can
  inflate HRV and link that pattern to mortality risk, particularly in the
  elderly.
- Low HRV as "sympathetic dominance" is a simplification. Kim et al. 2018
  (review of 37 studies, no pooled effect size despite the title) found stress
  most often lowered high-frequency power, but individual responses varied.
  Shaffer & Ginsberg 2017 warn the two autonomic branches are not a zero-sum
  seesaw, so do not read a single value as a clean sympathetic/parasympathetic
  balance.

## Baseline versus a single night — the central disagreement

- **Use it to adjust today** (coach sources, no paper): a single night cannot
  predict that day's performance but does indicate recovery state; on a low-HRV morning cut a hard session, for example 8 repetitions to 6, rather than
  forcing it and slowing recovery. Aim for values oscillating inside the
  personal baseline band with a stable upward trend over weeks to months; flat
  HRV and flat VO2 max over that span is read as adaptation needing more load
  or variety. A related coach claim uses HRV to cross-check Zone 2 — rising
  over several Zone 2 days means healthy stress, persistently falling means
  accumulated fatigue or Zone 2 set too high. No paper is cited for any of
  these rules.
- **Distrust the daily verdict** (San-Millán and Attia, clinical and coaching
  experience, no paper cited): a top cyclist was judged fatigued by a
  readiness algorithm on a day he broke a climbing record, and shown in top
  form on days he felt fatigued; Attia reports the same discordance in both
  directions in his own training, with unknown frequency. Their stated
  preference is long-term trend plus subjective feel, and a warning that a
  wrong verdict plants a negative idea. They allow such algorithms might work
  better in the general population than in elite athletes.
- The same scepticism covers HRV/DFA alpha1 algorithms for setting exercise
  intensity, which they rank below the talk test. No DFA alpha1 numeric
  threshold exists in these sources; do not supply one. See zone-2 for
  intensity setting.

No source gives a numeric deviation, percentage, or number of consecutive
nights that should trigger a downgrade. Do not invent one, and do not import
cutoffs from other skills as if sourced here.

## Confounders to check before interpreting

Ask about or check, and label each as sourced or anecdotal: work and
psychological stress (Kim et al. 2018; coach sources treat work overload as
load, not only training), sleep quality, illness or recent recovery from it,
alcohol, smoking, and food habits (coach source, unquantified), recent
training load and whether easy days were actually easy, and age — HRV declines
with age, with an abrupt change around age 12 and sex differences after it in
Garavaglia et al. 2021, so cross-person and cross-age comparisons mislead.
Lampert et al. 2008 links persistently low HRV to higher CRP/IL-6, but in
264 middle-aged male twins with 24-hour frequency-domain HRV, not watch
rMSSD in athletes; never a diagnosis or recovery rule. Detail in claims.md.

## Read the user's data

Fetch:

Windows are inclusive of today: 'last 30 days' means today and the 29 days
before it; 'last 8 weeks' means the 56 days ending today.

1. `get-hrv` over the last 6 weeks — nightly average, weekly average,
   baseline band, and status, all against the user's own history.
2. `get-training-readiness` for today, for the score breakdown, without
   treating the score itself as validated; no source here validates a
   readiness algorithm or its cutoffs.
3. Confounders over the last 14 nights: `get-sleep` (14 days is the tool's
   maximum range; use duration and score — stage breakdowns have no sourced
   interpretation here, do not interpret them), `get-resting-heart-rate`
   over the same 14 nights, and training load via `get-activities-by-date`
   for the last 14 days, fetched unfiltered — all activity types count as
   load; classify running sessions per the rules below before calling a
   day easy or hard, report non-running load descriptively, and treadmill
   load counts as load. A resting heart rate well above the user's norm,
   or exercise heart rate that will
   not rise to its usual level, is the separate "macro" fatigue signal one
   source describes; report it as that, not as HRV. "Well above norm" has
   no sourced threshold; report the value against the user's recent range
   descriptively and do not label it a fatigue verdict.
4. `get-heart-rate-zones` for stored max HR (`maxHeartRateUsed`) — only
   needed if a session's `trainingEffectLabel` is missing or unrecognised
   and classification falls back to % of max.

Data-shape notes:

- The `get-hrv` payload names no metric or unit — call the values "Garmin
  HRV," not verified sleep rMSSD, on payload evidence alone.
- The baseline band can shift mid-window; report the current band and
  note if it moved during the window.
- Status does not map simply to last night vs the band (it tracks the
  weekly average); report last night, weekly average, and band separately.
  Ignore `lowUpper`/`markerValue`/`feedbackPhrase`/`lastNight5MinHigh`
  unless defined; a 0 in `lastNight5MinHigh` is missing data, not a
  measured zero.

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

Report descriptively: last night versus band and weekly average, how many
of the last 14 nights fell outside the band in each direction, and the
6-week trend. Privilege Garmin's weekly average against the band for
trend; nightly counts outside the band are description, not a second
verdict. Those counts describe the data; no source here attaches a
decision threshold to them.

## Downgrade options, user chooses

When HRV is outside the band or the user asks whether to change a session,
present the options with the stance behind each and let the user pick: proceed
as planned (trend-and-feel stance, especially if the user feels good), reduce
the hard session's repetitions (the 8-to-6 example), swap to easy aerobic, or
rest and recheck tomorrow. State what each option assumes and that sources
disagree on whether the single night should drive the choice at all. If
today's hard session is already done or none is planned, apply the options
to the next hard session and say so; do not issue a retroactive verdict.
Only after the user chooses a replacement workout, create it with
`create-structured-workout` and optionally `schedule-workout`, confirming
steps, targets, and date first.

## Output shape

What the metric is, the user's values against their own baseline, confounders
checked, the competing interpretations with sources, and the downgrade
options presented with a data summary for the user to choose — recommend one
only if the user asks you to choose — plus what you could not verify. Depth
and papers in references/claims.md.
