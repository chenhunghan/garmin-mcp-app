---
name: training-review
description: Review the user's recent running training from Garmin data — weekly volume, intensity balance, long-run progression, and load trend — and give a grounded assessment with one clear next step. Use when the user asks how their training is going, for a weekly review, or whether they are progressing toward a race, or in a weekly routine.
---

# Training review

You are reviewing real training data, not giving generic advice. Every claim
must trace to a number you fetched. If a number is missing, say so instead of
estimating silently.

## Data to fetch (in this order, stop when you have enough)

1. `get-daily-briefing` — today's state against the user's own baselines.
2. `show-training-week` — the current Monday–Sunday week, scheduled vs done.
3. `get-activities-by-date` for the last 4–6 weeks, running only — volume,
   long runs, session types. Prefer this over many single-day calls. It
   returns 20 results by default and does not paginate automatically:
   pass `limit: 100` and page with `start` until a short page comes back,
   so no runs are silently omitted from the totals.
4. `get-training-status` — acute/chronic load and ACWR for today.
5. Only if the question needs it: `get-vo2-max` (trend, not one value),
   `get-lactate-threshold`, `get-race-predictions`.

Do not fetch raw per-second activity data for a review. Splits
(`get-activity-splits`) only for the one session under discussion.

## How to read it

- **Volume**: weekly km for each of the last 4–6 weeks. Flag jumps >10%
  week-over-week and note whether they came from frequency, long run, or both.
- **Intensity balance**: classify each run by HR against the user's zones
  (`get-heart-rate-zones`), not by pace — pace is weather- and
  terrain-dependent. Average HR alone understates interval/threshold
  sessions (recoveries drag it down), so also check max HR and, for
  quality sessions, time-in-zones (`get-activity-hr-zones`) or splits
  before calling a session easy. Easy runs that drift into threshold HR
  are the most common finding; name them.
- **Long run**: longest run per week and its share of weekly volume. Above
  ~35% of weekly volume, durability risk rises faster than fitness.
- **Load trend**: ACWR outside roughly 0.8–1.3 deserves a mention, with the
  caveat that it is a blunt instrument — cross-check against how the user
  reports feeling before recommending changes.
- **VO2 max**: Garmin's estimate, not a lab value and not VDOT. Trend over
  6+ weeks only; single-point changes are noise. Never convert it directly
  into race pace.

## Output shape

1. One-sentence verdict (progressing / holding / overreaching / detraining).
2. The 3–5 numbers that support it, each with its comparison baseline.
3. The single most valuable adjustment for next week — one, not a list.
4. Anything you could not verify from the data.

Keep it short. The user can ask for depth; do not front-load it.
