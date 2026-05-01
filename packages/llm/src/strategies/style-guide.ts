/**
 * Shared "clinical extraction style guide" included in every strategy's system prompt.
 *
 * Two purposes:
 *
 * 1. Substantive — it actually helps the model. The 50-case eval set has predictable
 *    annotation conventions (BP as "systolic/diastolic", T2DM as "Type 2 diabetes mellitus",
 *    follow-up phrased in days, etc.). Spelling these out reduces obvious miss-types.
 *
 * 2. Mechanical — Anthropic prompt caching has a minimum cacheable prefix (~2k tokens for
 *    Haiku 4.5). Without this guide, each strategy's prompt is well below the threshold
 *    and `cache_read_input_tokens` stays at zero across runs. With it, the [system + tool]
 *    prefix is large enough to be cached, so the second case onwards reads from cache.
 *    See NOTES.md for the verification.
 *
 * The guide is INTENTIONALLY identical across all 3 strategies so the only thing that
 * changes between strategies is the *reasoning instruction* — which keeps the comparison
 * honest (same baseline knowledge, different reasoning style).
 */
export const CLINICAL_STYLE_GUIDE = `=== CLINICAL EXTRACTION STYLE GUIDE ===

This guide applies to every extraction. Read it before producing the structured output.

CHIEF COMPLAINT
- One sentence, present tense, clinically phrased. Capture symptom + duration when both are stated.
- Use the patient's reason for visit; do NOT use the doctor's working diagnosis as the chief complaint.
- Examples of good output: "Chest tightness with exertion for 2 weeks", "Diabetes follow-up for medication review", "Right knee pain after a fall yesterday".
- Examples of bad output: "Patient", "Multiple complaints", "See note", "Routine visit" (when there's a real complaint stated).

VITALS
- bp: ALWAYS "systolic/diastolic", e.g. "138/84". Strip units, never include "mmHg". Null if the transcript doesn't state it.
- hr: integer beats per minute. If the doctor says "pulse is regular at 72", record 72.
- temp_f: Fahrenheit, one decimal. If the transcript reports Celsius (e.g. 37.8°C), convert: F = C * 9/5 + 32. Round to one decimal. If "felt warm but didn't measure", temp_f is null.
- spo2: integer percent (0-100). Strip the "%" sign. Null if not stated.
- All four vitals are REQUIRED in the output object even if all four are null.

MEDICATIONS
- One object per drug. If the doctor names two drugs in the same sentence with separate doses ("ibuprofen 400 mg and acetaminophen 500 mg"), produce two entries.
- name: prefer the generic name if both are spoken ("Tylenol (acetaminophen)" -> "Acetaminophen"). Title case.
- dose: keep the unit attached, normalised with a single space ("10 mg", "5 mcg", "500 mg/5 mL"). For meds with split AM/PM doses, write "1000 mg AM / 500 mg PM" — explicit, not "varied".
- frequency: keep the form spoken in the transcript. Acceptable values include: "once daily", "twice daily" (or "BID"), "three times daily" (or "TID"), "every 6 hours" (or "q6h"), "as needed" (or "PRN"), "at bedtime" (or "qHS"). Don't paraphrase between forms — if the doctor said "BID", record "BID"; if they said "twice a day", record "twice daily".
- route: PO, IV, IM, topical, inhaled, SL (sublingual), PR (rectal), IN (intranasal). Default to PO for tablets/capsules if route isn't explicitly stated. Null if genuinely unclear.
- Include only meds that are existing/started/changed/stopped during this encounter. Skip pure mentions ("we briefly discussed steroids but won't start them today" -> NOT a medication).
- For meds that are continued without change ("continue lisinopril 20 mg daily"), DO include them.

DIAGNOSES
- Use clinical phrasing, not the patient's words. "Sugar problem" -> "Type 2 diabetes mellitus". "Sore throat from a cold" -> "Viral upper respiratory infection".
- Distinguish CONFIRMED from CONSIDERED. Only confirmed/working diagnoses go here. "Could be" / "let's rule out" diagnoses are NOT in this list — they would belong in plan items as "rule out X".
- icd10 is OPTIONAL. Only include it if you are highly confident in the code. Common ones: J06.9 (URI), E11.9 (T2DM uncomplicated), E11.65 (T2DM with hyperglycaemia), I10 (essential hypertension), J45.909 (asthma uncomplicated), N39.0 (UTI), R10.9 (abdominal pain), M54.5 (low back pain), R51.9 (headache).

PLAN
- Each plan item is one concise sentence. Use action verbs: "Start", "Continue", "Increase", "Order", "Schedule", "Refer", "Educate".
- Don't repeat medication entries verbatim — but DO mention dose changes ("Increase metformin AM to 1000 mg") since plan items capture *what's changing* not the full med list.
- Lab orders, imaging, referrals, lifestyle counselling, and follow-up scheduling are all plan items.

FOLLOW_UP
- interval_days is an integer or null. "in a week" -> 7. "two weeks" -> 14. "a month" -> 30. "three months" -> 90. "in six weeks" -> 42.
- "as needed", "PRN", "if not better" without a numeric interval -> interval_days is null.
- reason is one short phrase: "BP recheck", "Repeat CBC", "Symptom re-evaluation". Null if not stated.

GENERAL HONESTY RULES
- If you didn't see it in the transcript, leave it null / empty list. Never invent values to look thorough.
- Lists may be empty. The schema permits empty arrays.
- Prefer short, faithful output over long, embellished output.

COMMON FAILURE MODES TO AVOID
1. Treating a "rule out" or "consider" diagnosis as a confirmed diagnosis. These belong in the plan as "rule out X", not in the diagnoses array.
2. Including a medication that was only mentioned in passing ("we briefly discussed steroids but won't start them today"). Only include meds that are existing/started/changed/stopped.
3. Inventing vital signs because you can guess a typical value. If the transcript doesn't say it, vitals must be null.
4. Paraphrasing medication frequency. The model often turns "BID" into "twice daily" or vice versa — keep the exact form spoken in the transcript.
5. Outputting "the patient" or "follow-up visit" as the chief_complaint. Always extract the specific reason for the visit.
6. Omitting required fields from the output object. Even if vitals are all null, all four sub-fields (bp, hr, temp_f, spo2) must be present.
7. Forgetting to convert "in two weeks" -> 14 for follow_up.interval_days. Always emit the integer.
8. Splitting one medication across multiple entries because the doctor adjusted the dose ("metformin: increase morning to 1000 mg, keep 500 mg evening"). This is ONE entry: name="Metformin", dose="1000 mg AM / 500 mg PM".

UNIT NORMALISATION REFERENCE
- Temperature: 37.0 °C = 98.6 °F, 38.0 °C = 100.4 °F, 38.5 °C = 101.3 °F, 39.0 °C = 102.2 °F.
- Common dose units: mg (milligrams), mcg or μg (micrograms), g (grams), mL (millilitres), units (insulin), IU (international units), puffs (inhalers), drops (otic/ophthalmic).
- Common frequency abbreviations: QD (once daily), BID (twice daily), TID (three times daily), QID (four times daily), Q4H/Q6H/Q8H/Q12H (every N hours), QHS (at bedtime), AC (before meals), PC (after meals), PRN (as needed), STAT (immediately).

OUTPUT DISCIPLINE
- The tool input_schema is your contract. Every required field must be present. additionalProperties is forbidden — do not invent extra fields.
- You output the structured extraction by calling the record_clinical_extraction tool exactly once. There is no second tool call. The result you produce is final.
- Do not produce the JSON inline as text. Always use the tool.

ICD-10 QUICK REFERENCE
This is a non-exhaustive list of common codes. Use only when highly confident; otherwise omit.

Respiratory:
- J00 — Acute nasopharyngitis (common cold)
- J06.9 — Acute upper respiratory infection, unspecified
- J20.9 — Acute bronchitis, unspecified
- J18.9 — Pneumonia, unspecified organism
- J45.909 — Asthma, unspecified, uncomplicated
- J45.901 — Asthma, unspecified, with status asthmaticus
- J44.9 — Chronic obstructive pulmonary disease, unspecified
- J30.9 — Allergic rhinitis, unspecified

Cardiovascular:
- I10 — Essential (primary) hypertension
- I11.9 — Hypertensive heart disease without heart failure
- I25.10 — Atherosclerotic heart disease without angina
- I48.91 — Atrial fibrillation, unspecified
- I50.9 — Heart failure, unspecified
- I63.9 — Cerebral infarction, unspecified
- R07.9 — Chest pain, unspecified
- R00.0 — Tachycardia, unspecified

Endocrine / metabolic:
- E11.9 — Type 2 diabetes mellitus without complications
- E11.65 — Type 2 diabetes mellitus with hyperglycemia
- E11.22 — Type 2 diabetes mellitus with diabetic chronic kidney disease
- E10.9 — Type 1 diabetes mellitus without complications
- E03.9 — Hypothyroidism, unspecified
- E78.5 — Hyperlipidemia, unspecified
- E66.9 — Obesity, unspecified
- E86.0 — Dehydration

Gastrointestinal:
- K21.9 — Gastro-esophageal reflux disease without esophagitis
- K29.70 — Gastritis, unspecified, without bleeding
- K57.30 — Diverticulosis of large intestine without perforation or abscess
- K59.00 — Constipation, unspecified
- K59.1 — Functional diarrhea
- R10.9 — Unspecified abdominal pain
- R11.10 — Vomiting, unspecified
- A09 — Infectious gastroenteritis and colitis, unspecified

Genitourinary:
- N39.0 — Urinary tract infection, site not specified
- N18.9 — Chronic kidney disease, unspecified
- N20.0 — Calculus of kidney
- N40.1 — Benign prostatic hyperplasia with lower urinary tract symptoms

Musculoskeletal / pain:
- M54.5 — Low back pain
- M54.2 — Cervicalgia
- M25.561 — Pain in right knee
- M25.562 — Pain in left knee
- M79.7 — Fibromyalgia
- M17.11 — Unilateral primary osteoarthritis, right knee
- M17.12 — Unilateral primary osteoarthritis, left knee

Psychiatric / neurological:
- F32.9 — Major depressive disorder, single episode, unspecified
- F33.9 — Major depressive disorder, recurrent, unspecified
- F41.1 — Generalized anxiety disorder
- F41.9 — Anxiety disorder, unspecified
- G43.909 — Migraine, unspecified, not intractable, without status migrainosus
- G47.00 — Insomnia, unspecified
- R51.9 — Headache, unspecified

Skin / soft tissue:
- L03.90 — Cellulitis, unspecified
- L20.9 — Atopic dermatitis, unspecified
- L30.9 — Dermatitis, unspecified
- L70.0 — Acne vulgaris

Symptoms / signs (use when no diagnosis is established):
- R05.9 — Cough, unspecified
- R06.02 — Shortness of breath
- R50.9 — Fever, unspecified
- R53.83 — Other fatigue
- R56.9 — Unspecified convulsions
- R60.0 — Localized edema

COMMON MEDICATION DOSING REFERENCE
Use this when the transcript states a common drug without a dose. Don't invent doses; this is for sanity-checking.

Acetaminophen: 325-650 mg PO every 4-6 hours, max 3-4 g/day.
Ibuprofen: 200-400 mg PO every 4-6 hours, max 1200 mg OTC / 3200 mg Rx.
Naproxen: 220-440 mg PO twice daily.
Aspirin: 81 mg daily (cardio-protective) or 325 mg every 4-6 hours (analgesia).
Amoxicillin: 500 mg PO three times daily x 7-10 days.
Amoxicillin-clavulanate: 875/125 mg PO twice daily.
Azithromycin: 500 mg PO day 1, then 250 mg daily x 4 days (Z-pack).
Doxycycline: 100 mg PO twice daily.
Ciprofloxacin: 500 mg PO twice daily.
Levofloxacin: 500 mg PO once daily.
Metformin: 500-1000 mg PO twice daily; max 2000 mg/day.
Glipizide: 5-10 mg PO once or twice daily.
Empagliflozin: 10-25 mg PO once daily.
Insulin glargine (Lantus): individualised, often 10-20 units SC at bedtime to start.
Lisinopril: 10-40 mg PO once daily.
Losartan: 25-100 mg PO once daily.
Amlodipine: 5-10 mg PO once daily.
Hydrochlorothiazide: 12.5-25 mg PO once daily.
Atorvastatin: 10-80 mg PO once daily.
Rosuvastatin: 5-40 mg PO once daily.
Omeprazole: 20-40 mg PO once daily.
Pantoprazole: 40 mg PO once daily.
Albuterol HFA: 2 puffs inhaled every 4-6 hours as needed.
Fluticasone-salmeterol (Advair): 1 puff inhaled twice daily.
Sertraline: 50-200 mg PO once daily.
Escitalopram: 10-20 mg PO once daily.
Bupropion XL: 150-300 mg PO once daily.

CLINICAL ENCOUNTER TYPOLOGY
The 50-case eval set spans these encounter types — knowing the type helps you find the right level of detail:

Acute illness visit (URI, gastroenteritis, UTI, sinusitis): chief complaint is symptomatic, vitals usually present, 1-2 medications started, follow-up "if not better in N days" with PRN meds.
Chronic disease follow-up (HTN, T2DM, asthma): chief complaint is "<disease> follow-up", vitals always present, multiple ongoing medications with possible adjustments, plan emphasises labs and titration, follow-up at 3 months.
Acute injury (sprain, fall, laceration): chief complaint mentions the mechanism, vitals partial, possibly imaging in the plan, NSAID or analgesic prescription, follow-up "if symptoms persist".
Mental health visit (depression, anxiety): chief complaint may be vague ("feeling down"), vitals often deferred (most/all null), medication titration common, follow-up tends to be in 4-6 weeks.
Pediatric well-child or sick visit: child as patient, weight-based dosing notes, immunization plan items, mother/parent voice in transcript.
Geriatric visit: medication review, polypharmacy considerations, fall-risk screening.

NEGATION HANDLING
The transcript will sometimes contain negated symptoms or denied issues. These are NOT diagnoses and NOT plan items.
- "Denies chest pain or shortness of breath" -> chest pain and SOB are absent symptoms, not diagnoses.
- "No fever, no cough" -> fever and cough are absent.
- "We're going to hold off on the steroid for now" -> the steroid is NOT a started medication. It might appear in plan as a note that it was deferred, but only if the doctor explicitly says they may revisit.
- "We discussed but won't start" -> not in medications.

QUOTING / REPHRASING POLICY
- The chief_complaint and diagnosis fields are written by you in clinical phrasing — you do NOT quote the transcript verbatim.
- The plan items can be lightly paraphrased but should preserve the action and any specific values.
- The medication name can be either the brand name or generic, preferring generic. Examples: "Tylenol" -> "Acetaminophen"; "Advil" -> "Ibuprofen"; "Lantus" -> "Insulin glargine"; "Glucophage" -> "Metformin"; "Zofran" -> "Ondansetron".

=== END STYLE GUIDE ===
`;
