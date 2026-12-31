---
name: course-routes
description: Find or build a GPX route, verify it, and save it as a Garmin course for watch navigation — race routes, long-run loops, trail loops, other activities. Use when the user asks for a route on their watch, to import a GPX, to preview a race course, to plan where a long run goes, or to list or delete saved courses. For how long the long run should be use marathon-plan; for race pace and fueling use race-readiness. Workout structure is the create-structured-workout tool, not this skill: a course says where, a workout says how hard.
---

# Course routes

A course is a saved route the watch can navigate. Your job is to get a
route whose source and errors are known, save it once with the user's
OK, and tell the user exactly what still needs their hands. Never
present a reconstructed or stale route as the official one.

Preview or plan-only requests end at verification and a report. Call
`create-course-from-gpx` only when the user asked to save or import;
approving a shown route is not by itself a save request.

## Source the GPX, best first

Confirm the event, distance, date or edition, lap structure, and
start/finish before sourcing — same-named races in one city can be
different events, and one event can publish several distances.

1. **Official organizer GPX.** Check the organizer's site and any
   route-map service it links. The download is often hidden: a map
   page may expose only one distance's button while its page data
   references the others. Treat a hidden reference as unproven until
   its provenance and geometry match the event and distance above.
   Look before declaring there is no GPX.
2. **Official map, reconstructed.** If only a PDF or image map exists,
   rebuild the route along real paths (OpenStreetMap data or a routing
   tool) and label it reconstructed, with the map it came from.
3. **Third-party GPX** of a previous edition or the same route. Label
   the source and year; routes change between editions.
4. **Generated loop** for training runs, built from map data to the
   requested distance (design rules below).

Label the route year whenever it is unconfirmed: the description says
"2026 route, 2027 not yet published", not just the race name. Never
invent or hand-draw coordinates from memory. If you cannot reach the
organizer's site or route over real map data, say so and ask the user
for a GPX file or link.

## Verify before importing

Parse the whole GPX; if you cannot, say verification was not performed
and import only if the user explicitly accepts that.

- **Distance against expectation.** Sum the track-point distances
  (including joins between segments) and compare with the advertised
  distance. An official GPX can still be off: one observed
  hand-drawn half-marathon route measured 21.64 km, about 500 m long.
  Investigate a gap over ~0.5%; stop and ask over ~2% unless the
  difference is explained (wrong variant, extra lap, centreline).
  On race day the course markers, not the watch's remaining
  distance, are the truth.
- **Both ends and direction.** Check start, finish, direction, laps,
  and — for a loop — that it closes near its start. A reversed or
  one-lap-of-two file passes a start-only check.
- **Segments, tracks, gaps.** Count them before importing. Several
  segments or tracks are merged into one course, joins included, so
  a file holding alternatives, separate days, or a transport gap
  becomes one wrong route. Ask whether they are one continuous route
  when there is more than one track or a join that is not a short
  pause. Check the largest point-to-point jump inside segments too,
  and implausible time jumps when timestamps exist: zero distance or
  an implausible jump means this is not the intended route.
- **Track points, not route points.** Import needs at least two
  `<trkpt>` points with valid lat/lon under `<trk>/<trkseg>`. If a
  track matching the expected ends and approximate distance exists,
  use it and ignore any route points beside it. If only `<rtept>` route points exist,
  convert by routing between them along real paths, then re-verify;
  renaming tags gives straight-line shortcuts across blocks and
  terrain. If you cannot route it, say so instead of importing the
  skeleton. Waypoints and course points may not transfer as alerts;
  do not promise aid-station or turn cues from them.
- **Elevation is Garmin's number.** Garmin reports its own gain; do
  not promise the GPX `<ele>` or organizer figure. The result can
  differ in either direction — one observed flat city marathon read
  264 m against ~107 m claimed. Report it as Garmin's number, not
  the course's truth.

## Import once, then verify

1. Call `list-courses` first. It returns courseId, name, distance,
   type, and created date — no geometry, any field possibly null,
   type possibly a numeric ID; null is unknown, not a mismatch. A
   course with the same or recognizably same route name and distance
   within ~0.1% is a possible duplicate: stop and offer reuse,
   replace, or keep both, showing created dates. Say "none found in
   the returned list", never "no duplicate exists" — list
   completeness is unverified, and the list cannot confirm an
   existing course's privacy.
2. Call `create-course-from-gpx` with the GPX text (max 5,000,000
   characters; simplify an over-dense track, preserving shape and
   turns, never truncate it, and re-verify after simplifying), an
   explicit name (max 128 characters), and the
   `activityType` matching the profile the user will open on the
   watch (`running`, `trail_running`, `hiking`, `walking`,
   `cycling`; the default is `trail_running`). Front-load the name's
   distinguishing token — many watches show only the first ~15
   characters, so "27CityM-26route" beats "City Marathon 2027
   (2026 route)". Never put a home address in name or description.
   Put source and caveats in `description` (max 512 characters),
   e.g. "Official GPX, 2026 route; measures 21.64 km".
3. If create fails, follow the error's wording: retry only when it
   says nothing was saved or sent, and any stated precondition
   (such as sign-in) is met. On an unknown outcome, check
   `list-courses`: if a matching course is present, do not retry —
   report its courseId and have the user check its privacy and type
   in Garmin Connect at once, since the list cannot confirm them.
   If none is present, absence is not proof; ask the user to check
   Garmin Connect or explicitly accept duplicate risk before
   retrying. There is no course-edit tool; a geometry fix means
   recreate, verify, then delete the old course, with the user's OK.
4. Read the result back: courseId, name, Garmin's distance in the
   user's units, elevation gain, and whether Garmin confirmed
   `privacy: private` and the requested activity type. Absent
   distance or gain is "not reported", not zero. Relay the result
   note and warnings verbatim, including any merged-segments
   sentence. Compare Garmin's distance with your computed and the
   advertised distance: investigate above ~0.5%; above ~2% treat
   the course as unverified until explained, do not send it to the
   watch yet, and offer delete and recreate. If Garmin reports the
   course is not private, tell the user to set it private or delete
   it now, especially for a home-start route. A wrong reported type
   is changed in Garmin Connect or by delete and retry. Unconfirmed
   privacy or type is unknown, not private — say which.

Delete only on request: identify the exact course via `list-courses`
(courseId, name, distance, created date), confirm that specific
course, then call `delete-course`. It is permanent, and it does not
remove a copy already sent to the watch; that is deleted on the
watch. For a replacement, record the old courseId first, create and
verify the new course, then delete that exact old ID; if creation or
verification fails or is unknown, keep the old course. On an
unknown-outcome delete error, retry only if the same courseId is
still listed; if absent, report absence from the list, not proven
deletion.

## Getting it on the watch

Saving a course puts it in the account, not on the watch, and only
compatible devices can receive courses. After a save, give the
remaining steps: Garmin Connect app → More → Training & Planning →
Courses → this course → send icon → choose device, then sync. On the
watch, select — do not start — the matching activity profile, then
Navigation → Courses → Do Course → Start. Menu wording varies by
app version and model.

Set expectations by watch class. Watches with maps and course-map
support can show the route over a basemap. Watches without maps (e.g. Instinct) show
breadcrumb navigation: route shape, your position, remaining
distance, and off-course or turn alerts if enabled and present for
this course and model — no street or trail names, so ambiguous
junctions still need the user's judgment.

## Designing a training loop

Confirm what changes the route if unstated: start point, target
distance and tolerance, surface (road or trail), and when it will be
run. For a home start, confirm the exact start, offer a nearby
intersection instead, and get explicit OK after warning that privacy
is only known after import and the geometry itself reveals home if
the course is not private. The rules below are defaults, not every runner's
preferences — state them and let the user override.

- Prefer a loop over out-and-back, avoid repeating segments, and
  close the loop at the start. Vary direction and area from previous
  loops only when you actually know them; do not invent history.
- Minimize traffic-light crossings: waterfront paths, greenways,
  park paths, and underpasses over street intersections. Report
  crossings as "at least N found, at …" — map data on signals,
  surface, lighting, and access is incomplete, so never present
  counts or "cleared/lit" as certain.
- In wind, prefer sheltered inland, park, and built-up segments over
  exposed bridges and shorelines; check the forecast wind for the
  run window and say which segments stay exposed.
- In winter, prefer lit, cleared, paved paths; keep runners off ski
  tracks, and flag unlit or gravel segments where ice is likely.
- When rules conflict, safety and user-specified constraints come
  before exact distance within tolerance, shelter, and variety.
  Show the route, its computed distance, and its weak points, and
  get approval before saving; a generated junction may not match
  the ground, so ask the user to report where it felt wrong.

## Known limits

- A GPX whose points jump between far-apart locations counts the jump
  in the distance, with no warning; identical points make a
  zero-distance course. Verification above is how either is caught.
- Duplicates are not detected for you, and `list-courses` cannot see
  route geometry, confirm privacy, or prove completeness.

## Output shape

After a save: route source and confidence, computed vs Garmin vs
advertised distance with any gap named, the saved course (courseId,
name, privacy and type as confirmed, gain), remaining exposed or
signalized segments for a generated loop, and the Send to Device
steps. Preview, list, and delete requests report only what was
checked or changed. Flag assumptions that change source, distance,
start, privacy, or watch behaviour.
