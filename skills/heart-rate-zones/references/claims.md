# Heart-rate zones claims and references

Claims with their sources. "Coach/vendor" = no paper cited for the
claim; label such claims when presenting them. Read the paper itself
when a detail here is not 100% clear; if you cannot, say so.

## Max HR — formulas, observed peaks, field tests

- Age formulas (coach source summarising ACSM textbooks; no paper
  named for any formula): 220 − age, "large error", yet usable as a
  rough reference for the general public (author aged 45; formula
  175 vs measured about 180); 208 − 0.7 × age, "more accurate"
  (176.5 for the same author); 216.6 − 0.84 × age for ages 4–34
  (age 30 gives 191.4). No error magnitude in bpm, no derivation
  population beyond the 4–34 range, and no validation study is
  given. Do not attach bpm error bars to any formula.
- Placeholder-only position: several sources say measure max HR,
  do not rely on 220 − age; one Garmin setup walkthrough allows
  220 − age only until auto-detection updates it (coach source).
  Attia/San-Millán: percentages need measured max, not a formula
  prediction (clinical/coach source).
- Untested-max warning (coach source): author claims over 90% of
  runners have never truly tested max HR, using 220 − age or the
  highest watch value instead; a wrong max makes Zones 1–5 all
  wrong. The 90% figure is his assertion, no survey cited.
- Progressive interval test (coach source): track, 800 m slow
  warm-up, then 800 m reps accelerating (his example starts at
  6:00/km, next 5:30/km) with 400 m jog recoveries, continuing
  until failure; max HR is the final rep's 10–15 s average HR.
  His software estimate was 179 vs instantaneous peak 180. He
  recommends a chest strap for extreme values. The example paces
  are his, not a prescription for other runners.
- Named but untested options (coach source): 5 km race effort,
  track interval test, treadmill test, compared in one person for
  accuracy, safety, and suitability. Only the 5 km attempt was
  performed and it failed at 2 km in strong wind and rain the day
  after a race; glycogen and strength unrecovered, legs soft,
  speed and therefore HR would not rise. Lesson stated: do not
  stack an ultra-hard session the day after a race or hard
  workout; refuel and test the following week.
- Intervals after warm-up (coach source): with a training habit
  and a device, warm up 10 min then run an interval session to
  reveal max HR; his example, last of 6 Yasso 800s peaked at
  179 bpm. Whether an interval peak equals true max is not
  addressed in the source.
- Garmin auto-detection (vendor): max HR and lactate threshold
  auto-detection toggles live under User Profile, Heart Rate and
  Power Zones, Auto Detection. If LTHR is not detected, vendor
  troubleshooting says intensity may be too low to compute VO2 max,
  and varied intensities let the watch self-correct over time.
  No accuracy figure for auto-detected max HR exists in the
  sources.

## Safety and confounders

- Healthy-adults limit (coach source): testing guidance is for
  healthy adults; people with cardiovascular problems should test
  only under a doctor's or coach's instruction or supervision.
  Same source; build at least 3 months of regular exercise before
  HIIT, cardiovascular disease needs a doctor's direction. These
  statements concern VO2 max testing and HIIT in that source;
  applying them to max-HR field tests is this skill's screening
  policy, not a quoted protocol.
- Pre-test conditions (coach source, stated for no-equipment VO2
  max estimate tests): no strenuous exercise or alcohol for 24 h,
  no caffeine for 12 h, no smoking for 3 h, no HR-affecting
  medication such as beta blockers; heat and humidity also move
  HR. Present with that original context, not as a validated
  max-HR test protocol.
- Suppressed HR under fatigue (San-Millán, clinical observation):
  usual Zone 2 HR 130–138 but struggling at 110–115, or intervals
  normally 180–185 reaching only 170, signals recovery or glycogen
  problems; Tour riders' max HR 195 in week one vs 170 in the
  final week. His hypothesis; low glycogen reduces catecholamine
  release, suppressing HR response. Remedy stated; rest, sleep,
  carbohydrates, usually recovered in 1–2 days.
- Beta blocker (Attia self-experiment, n=1): propranolol let him
  hold at 68% of max HR the power that normally took 80–81%, with
  very poor perceived effort. HR anchors are not comparable on and
  off such medication.
- Sensor ranking (coach source): chest strap (ECG principle, most
  accurate and immediate) above watch/band green-light optical
  (algorithm-dependent) above manual pulse (radial, brachial, or
  carotid; after exercise start within 5 s, count 15 s, multiply
  by 4; do not press the carotid hard). A second coach source
  agrees strap beats optical for immediacy. No bpm error figures
  for any sensor exist in the sources.
- HR lag (Hunt et al. 2015 [7]): HR response to intensity change
  has a time constant around 1 min on a treadmill; short efforts
  end before HR catches up. A coach source adds wrist optical
  sensors lag further, which is why his 30 min threshold test
  averages only the last 20 min unless a strap is worn.

## Resting HR

- Watch average (coach walkthrough): if the watch is worn
  sleeping, enable Garmin's resting-HR average ("use average") so
  it updates as resting HR falls with training; otherwise test
  resting HR and enter an approximate value. No test protocol is
  given.
- Morning elevation as fatigue signal (San-Millán): example of a
  usual 50 bpm rising to 65 bpm when fatigued. No threshold for
  "abnormal" is defined; compare against the user's own norm.
- Resting HR enters zone maths only through %HRR; two people with
  max 200 and resting 60 vs 50 get 158 vs 155 bpm at 70% HRR
  (coach source). Absolute HR is not comparable across people;
  judge by percentage of the usable range between resting and max
  (coach source; his 182 bpm is his Zone 4, sustainable about
  10 km to half marathon, while a questioner's 182 was near
  maximal).

## Zone-setting methods in conflict

- % max HR boundaries: Garmin factory default Zone 1 50–60%,
  Zone 5 90–100% (vendor; max 180 example gives 90–108 and
  162–180 bpm). Zone 2 at 60–70% (watch defaults, several
  coaches) vs 70–80%, consensus table 67–82% (Sitko et al. 2025
  [1], 14 experts, cycling-oriented panel) vs sedentary VT1 at
  50–60% of max (Sitko summary). Attia's own Zone 2 sits at
  78–81% of measured max; starting range 70–80% with talk-test
  adjustment, warning that 70% vs 80% corresponded to lactate
  1.7 vs 5 mmol/L in the same framing (Attia/San-Millán).
- Fixed percentages criticised: LT at 60–90% of max HR and MLSS
  at 75–97% across 100 people (46 women, 54 men; cycling ramp
  test plus 30 min constant-load trials; Iannetta et al. 2020
  [2]); fixed percentages of maximal anchors have "little merit"
  for eliciting domain-specific responses (Jamnick et al. 2020
  [3], review). Implication; a correct max HR does not make
  %max zones physiologically uniform across people.
- %HRR/Karvonen: target = (max − resting) × % + resting. Coach
  claim; using both anchors makes it more accurate and applicable
  than %max, which gives identical zones to two people sharing a
  max HR regardless of age, sex, or resting HR. No paper in the
  sources validates %HRR against metabolic thresholds; Jamnick
  et al. 2020 [3] criticises fixed percentages of maximal anchors
  generally. Present the coach claim and the review critique
  together.
- EMTIR bands in %HRR (coach source, attributed to Jack Daniels):
  E easy 59–74, M marathon 74–84, T threshold 84–88, I interval
  88–95, R repetition 95–100. The walkthrough's spoken M range
  overlapped T and is treated in the source summary as a slip;
  M upper edge meets T at 84. Numbering trap; EMTIR maps to
  cycling-style Zones 2–6, so easy running sits in Garmin Zone 1
  (grey), and reaching Garmin Zone 2 (blue) usually means too
  fast or too hot. One runner's HR 146 is Zone 4, Zone 2, or
  Zone 1 under three systems (coach source). Always name the
  system.
- Safe-aerobic ceiling claims (coach source): under 74% HRR is a
  safe aerobic range; under %max, staying near or below 80%
  (age 30, max 190, gives 152 bpm) gives enough aerobic stimulus,
  while default 60–70% Zone 2 is too weak. Another person's safe
  value may not suit the user. No paper cited.
- %LTHR: Garmin offers %LTHR as a zone basis (vendor). No
  complete %LTHR five-zone table exists in the sources. Fragments
  only; Zone 2 at 80–90% of threshold HR (coach source; his watch
  LTHR 168 gives 137–147 bpm, which other methods call Zone 3),
  and one coach's seven-zone system sets 88–95, 95–100, and
  100–105% of a 30 min test threshold for its Zones 3, 4, and 5.
  A threshold-calculator example (coach source, Phil Mosley
  calculator) puts Zone 5 from threshold HR 179 upward and Zone 4
  at 170–178; the calculator's percentages are not stated. Do not
  reconstruct a full table from these fragments.
- Threshold anchor quality: 30 min time trial threshold HR, SEE
  8.0 bpm vs lab 4.0 mmol/L criterion, n=27 competitive distance
  runners/triathletes (McGehee et al. 2005 [6]). Effort instruction
  conflicts; all-out even pace, sustainable 8/10, or 90–95% best
  effort across coach sources. Garmin's LTHR is auto-estimated
  from HR and pace (vendor); one coach source claims about 5%
  error, the vendor makes no accuracy claim. Present both.
- Talk test: protocol of 3 min stages speeding up 10–15 s/km on
  flat ground, same ~30-word passage each stage, first
  uncomfortable stage approximates LT1, that HR is a ceiling not
  a target (coach source). Evidence; last positive talk-test stage
  moved with ventilatory threshold after blood donation and after
  training in healthy young adults (Foster et al. 2008 [4]);
  review finds talk test and RPE valid for first and second
  ventilatory/lactate thresholds (Bok et al. 2022 [5]).
  Calibration conflicts; full comfortable conversation or even
  singing as Zone 2 (several coaches) vs easy chat as Zone 1 and
  strained-but-sustainable speech, audible effort on the phone,
  as the Zone 2 upper edge (San-Millán; Attia held a 45 min call
  at lactate 1.7–1.9 mmol/L). RPE 2–3/10 and nose-breathing
  appear as coach-source cross-checks.
- MAF 180 − age (coach sources): aerobic ceiling, with +5 bpm
  for trained healthy runners in one source; beginner-friendly
  single number. Critique in the same sources; ignores individual
  VT1 differences (author aged 46; MAF 134 vs his Zone 2
  140–142 bpm at 78–80% of max).

## Garmin configuration walkthrough

- Four bases (vendor): bpm, %Max HR, %HRR, %LTHR. Vendor choice
  guidance; %Max HR if max HR is known and occasionally tested,
  %HRR if resting and max HR are routinely measured, %LTHR if
  threshold HR is regularly tested with nearby equipment.
- Why it matters (vendor): training effect, training status, and
  training load judge intensity from HR zones; wrong settings
  discount all three. Manually edited percentages can be
  unreasonable; vendor example, Zone 1 set to 50–96% classifies
  even maximal effort as low-intensity aerobic.
- Auto-detection and manual entry (vendor): enable max HR and
  LTHR auto-detection under User Profile, Heart Rate and Power
  Zones; a tested LTHR can be entered manually under Heart Rate,
  Threshold Heart Rate, then auto-detection disabled. Some models
  need a strap or guided test for LTHR; check the manual.
- Manual bpm entry (coach walkthrough, 2021 Epix; claimed same on
  Forerunner, Fenix, Epix): long-press middle-left button, User
  Profile, Heart Rate and Power Zones, Heart Rate, Zones; choose
  plain bpm rather than a percentage basis; enter lower limits
  from Zone 5 downward, upper limits follow automatically.
- %HRR setup (coach walkthrough): device settings, User Data,
  Heart Rate and Power Zones; enable max-HR auto-detection first
  (220 − age placeholder if unsure), resting HR on average, then
  set zone basis to %HRR and enter EMTIR percentages. Remove
  sport-specific HR zone sets unless deliberately wanted, or they
  override the general set.
- Tool limit: `get-heart-rate-zones`, `get-resting-heart-rate`,
  `get-lactate-threshold`, and `get-user-settings` read current
  values only. No available tool writes zones or anchors to the
  watch; configuration is manual on watch or Garmin Connect, then
  verified by re-reading.

## Papers

1. Sitko S, et al. What Is "Zone 2 Training"?: Experts' Viewpoint
   on Definition, Training Methods, and Expected Adaptations.
   International Journal of Sports Physiology and Performance.
   2025;20:1614–1617.
   https://zaguan.unizar.es/record/152001/files/texto_completo.pdf
   Abstract: https://pubmed.ncbi.nlm.nih.gov/40010355/
2. Iannetta D, et al. A Critical Evaluation of Current Methods
   for Exercise Prescription in Women and Men. Medicine & Science
   in Sports & Exercise. 2020;52:466–473.
   https://pubmed.ncbi.nlm.nih.gov/31479001/
   (abstract only — no open-access full text found)
3. Jamnick NA, et al. An Examination and Critique of Current
   Methods to Determine Exercise Intensity. Sports Medicine.
   2020;50:1729–1756.
   https://www.researchgate.net/publication/343321238_An_Examination_and_Critique_of_Current_Methods_to_Determine_Exercise_Intensity
   (author-uploaded full text on ResearchGate; no open-access
   version found)
4. Foster C, et al. The Talk Test as a Marker of Exercise
   Training Intensity. Journal of Cardiopulmonary Rehabilitation
   and Prevention. 2008;28:24–30.
   https://pubmed.ncbi.nlm.nih.gov/18277826/
   (abstract only — no open-access full text found)
5. Bok D, Rakovac M, Foster C. An Examination and Critique of
   Subjective Methods to Determine Exercise Intensity. Sports
   Medicine. 2022;52:2085–2109.
   https://www.researchgate.net/publication/360373091_An_Examination_and_Critique_of_Subjective_Methods_to_Determine_Exercise_Intensity_The_Talk_Test_Feeling_Scale_and_Rating_of_Perceived_Exertion
   (author-uploaded full text on ResearchGate; no open-access
   version found)
6. McGehee JC, Tanner CJ, Houmard JA. A Comparison of Methods
   for Estimating the Lactate Threshold. Journal of Strength and
   Conditioning Research. 2005;19:553–558.
   https://www.researchgate.net/publication/7665807_A_Comparison_of_Methods_for_Estimating_the_Lactate_Threshold
   (author-uploaded full text on ResearchGate; no open-access
   version found)
7. Hunt KJ, et al. Identification of Heart Rate Dynamics During
   Moderate-to-Vigorous Treadmill Exercise. BioMedical Engineering
   OnLine. 2015;14:117.
   https://link.springer.com/article/10.1186/s12938-015-0112-7

## Known gaps — do not fill from memory

- No bpm error figure for any age formula, no derivation
  population for 208 − 0.7 × age, and no paper validating one
  formula over another.
- No completed comparison of 5 km race, track interval, and
  treadmill max-HR tests; no validated field-test protocol with
  known accuracy against a lab criterion.
- No resting-HR measurement protocol (posture, timing, averaging
  window) and no normative resting-HR table.
- No complete %LTHR five-zone table, and no paper validating
  %HRR or %LTHR zone boundaries against metabolic thresholds.
- No accuracy figure for Garmin auto-detected max HR, resting HR,
  or LTHR from the vendor; the one ~5% LTHR error claim is a
  coach source.
- No safety screening questionnaire, contraindication list, or
  stop criteria for maximal testing beyond the healthy-adults
  and cardiovascular cautions above.
- No sport-specific guidance (running vs cycling max HR) and no
  age or sex adjustment for any zone method.
