---
name: race-readiness
description: Sanity-check Garmin race predictions against actual training (long-run durability, threshold pace, volume) and compute race fueling from the user's weight. Use when the user asks what pace/time they can run, whether a goal time is realistic, or how much to eat/drink in a race or long run.
---

# Race readiness

Garmin predictions are a starting point, not an answer. Your job is to check
them against what the user has actually done.

## Data to fetch

1. `get-race-predictions` and `get-vo2-max` (trend).
2. `get-activities-by-date`, last 6–8 weeks running: longest runs, weekly
   volume, threshold/tempo sessions (pace + HR together). It returns 20
   results by default and does not paginate automatically: pass
   `limit: 100` and page with `start` until a short page comes back, so
   the longest runs are not silently omitted.
3. `get-lactate-threshold` and `get-personal-records` for anchors.
4. `get-user-settings` for weight — fueling math needs it. Ask if absent.
   Garmin reports `weight` in **grams** (84100 means 84.1 kg) and `height`
   in cm: divide weight by 1000 before any per-kg math, and sanity-check
   the result is a plausible human weight before using it.

## Checking the prediction

- Garmin weights recent long-run volume heavily. If the longest recent run
  is far below race distance, the marathon prediction is pessimistic and
  will converge as long runs extend — say so rather than treating it as fate.
- Cross-check with threshold: sustainable marathon HR is typically ~82–86%
  of max HR for trained amateurs; marathon pace sits well below threshold
  pace. If the prediction implies running near threshold HR for 4 hours,
  it is optimistic regardless of VO2 max.
- VO2 max is not VDOT and not a race time. Durability (long runs ≥28 km,
  fueling practiced) limits marathon performance more than aerobic ceiling
  for most amateurs. Name the limiter explicitly.
- Give a range with conditions ("4:00–4:10 if the next two 30 km runs go
  well"), never a single false-precision time.

## Fueling math

- Pre-race (2–3 h before): 1–1.5 g carbs/kg body weight.
- During, efforts >2.5 h: target 50–60 g carbs/hour (up to 90 only with
  gut training and glucose+fructose mixes). Ramp in training: ~30 g/h,
  then 45, then target — never debut race-day intake on race day.
- Gel labels: packet weight ≠ carb grams. Compute carbs from the nutrition
  panel — (carbs per 100 g × packet size in g) / 100 — before prescribing
  a schedule.
- State the schedule in minutes and packets for the user's actual products,
  and ask about stomach tolerance after each rehearsal.

## Output shape

Prediction vs evidence, the limiter, a conditional range, and the fueling
schedule with its arithmetic shown. Flag every assumption.
