import type { PromptStrategy } from "./index";
import { CLINICAL_STYLE_GUIDE } from "./style-guide";

const SYSTEM = `You are a clinical information extractor. Given a doctor-patient transcript, you call the \`record_clinical_extraction\` tool exactly once with the structured fields.

${CLINICAL_STYLE_GUIDE}

ZERO-SHOT INSTRUCTION:
Read the transcript, then call the tool directly. Do not produce any prose outside the tool call.`;

export const zeroShot: PromptStrategy = {
  name: "zero_shot",
  system: SYSTEM,
  fewShots: [],
  userMessage: (transcript: string) =>
    `Extract the clinical information from the transcript below.\n\n<transcript>\n${transcript}\n</transcript>`,
};
