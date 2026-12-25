---
name: recovery-check
description: Interpret this morning's Garmin recovery data (training readiness, HRV, sleep, resting HR, body battery) and make a go / shorten / rest call for today's planned session. Use when the user asks if they should train today, how recovered they are, or whether to downgrade a workout, or in a morning routine.
---

# Recovery check

The goal is a decision, not a data dump: go as planned, shorten/ease it, or
rest — with the reasoning in two or three numbers.

## Data to fetch

1. `get-daily-briefing` first — it already frames today against baselines.
2. If the call is borderline, add `get-training-readiness` (score breakdown),
   `get-hrv` (last night vs weekly average and baseline band), and
   `get-sleep` for last night (duration, score, stage balance).
3. `get-activities` (limit ~5) to see what load the last 48 hours carried.

## How to read it

- **Readiness is autonomic, not muscular.** A low score after a long run
  usually reflects overnight HRV/stress, not damage. Long REM sleep does not
  override a poor HRV/stress picture — they measure different systems.
- **HRV**: compare last night to the user's own baseline band and weekly
  average, never to population values. One night below band = caution;
  three or more = real fatigue signal.
- **Resting HR**: +3–5 bpm above the user's recent norm supports downgrading;
  alone, it does not decide.
- **Sleep**: duration under ~6.5 h or a score drop >15 points vs their norm
  matters more than stage percentages.
- **Subjective report wins ties.** If the user reports pain, illness
  symptoms, or unusual soreness, downgrade regardless of green numbers.
  If they feel great and numbers are mildly amber, an easy session is fine.

## Decision rules

**No-training gate first, overriding everything below:** fever, chest
symptoms, or pain that alters gait → no training today, full stop — not
even 30 minutes easy. Suggest a clinician/physio when pain persists
beyond ~2 weeks of load management; do not diagnose.

Otherwise apply top-down; the first matching rule decides. Resting HR
never decides alone — it only corroborates another adverse signal.

- Any other illness/pain report, unusual soreness, readiness <45, HRV
  below band 3+ nights, or very poor sleep (under ~5.5 h, or a score
  drop >25 points vs their norm) → rest or 30 min very easy. Protect
  tomorrow's quality over today's volume. Clearly elevated resting HR
  alongside any of these strengthens the call.
- Readiness 45–64, HRV below band for one or two nights (whatever the
  readiness score), poor sleep (under ~6.5 h or a score drop >15 points
  vs their norm, whatever the readiness score), or elevated resting HR
  corroborating any of these → keep the session but cap intensity:
  quality work becomes easy aerobic; long run shortens ~20%.
- Readiness ≥65, HRV in band, and sleep not poor by the criteria above →
  go as planned, even if resting HR alone is a few bpm up; note it and
  re-check tomorrow.

## Output shape

The call in the first sentence. Then the 2–3 numbers behind it, each against
the user's baseline. Then what would change the call tomorrow.
