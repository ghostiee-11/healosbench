import type { PromptStrategy } from "./index";

/**
 * CoT differs from few-shot in TWO meaningful ways (not just "add 'think step by step'"):
 *
 *   1. The model is asked to FIRST emit a structured scratch in tagged XML — listing what
 *      vitals / meds / diagnoses / plan items it found and where in the transcript they
 *      were grounded — and THEN call the tool. This gives us free grounding evidence and
 *      tends to reduce hallucinated medications.
 *   2. The system prompt explicitly walks through ambiguous cases (negation, units, plural
 *      meds with shared dose, "we discussed" vs "we are starting") rather than just listing
 *      "rules". This is the primary lever — telling the model how to reason about the
 *      common failure modes is what changes its behaviour vs. zero/few-shot.
 *
 * No few-shot exemplars in this strategy: the goal is to compare *reasoning style* against
 * *exemplar style*. If we mixed both we wouldn't know which dimension moved the score.
 */
import { CLINICAL_STYLE_GUIDE } from "./style-guide";

const SYSTEM = `You are a clinical information extractor. For each transcript:

${CLINICAL_STYLE_GUIDE}

CHAIN-OF-THOUGHT PROTOCOL:

STEP 1 — Scratchpad (in <scratch> tags, before any tool call):
  - List every vital you can find with the exact quoted phrase from the transcript.
  - List every medication with: name, dose, frequency, route, and a quoted phrase that grounds it.
  - List diagnoses with their grounding phrase. Distinguish CONFIRMED ("we'll treat this as", "you have") from CONSIDERED ("could be", "let's rule out").
  - List plan items, each with a quoted phrase.
  - List any follow-up interval and reason, with the quoted phrase.
  Use null/empty list when the transcript is silent — do NOT invent.

STEP 2 — Edge-case discipline:
  - Temperature: convert Celsius to Fahrenheit if needed (F = C * 9/5 + 32). Round to one decimal.
  - "Felt warm but didn't measure" → temp_f is null, not a guessed value.
  - Negated symptoms ("no chest pain") are not diagnoses.
  - "Discussed but not starting" medications go in medications only if the transcript indicates they are continued/stopped/changed; mere mentions are excluded.
  - Plural meds with shared dose ("ibuprofen and acetaminophen 400 mg each") → one entry per drug.
  - For diagnoses, only include an icd10 if you are highly confident; otherwise omit the field.

STEP 3 — Tool call:
  After <scratch>, call \`record_clinical_extraction\` exactly once with the consolidated structured object. Do not write prose between the scratchpad and the tool call.`;

export const cot: PromptStrategy = {
  name: "cot",
  system: SYSTEM,
  fewShots: [],
  userMessage: (transcript: string) =>
    `Extract the clinical information following the scratchpad → tool-call protocol.\n\n<transcript>\n${transcript}\n</transcript>`,
};
