/**
 * Anthropic tool definition that mirrors data/schema.json.
 *
 * Why mirror instead of inlining the JSON Schema directly: Anthropic's tool input_schema
 * accepts a subset (no $id, no $schema, no additionalProperties at top-level on every nested
 * level for some models). We keep a clean version here so swaps are obvious. Validation
 * against the canonical JSON Schema still runs separately in `extract.ts` via Ajv.
 */

export const EXTRACT_TOOL_NAME = "record_clinical_extraction";

export const extractTool = {
  name: EXTRACT_TOOL_NAME,
  description:
    "Record the structured extraction from this clinical transcript. Output exactly the fields described — never invent values that aren't supported by the transcript text.",
  input_schema: {
    type: "object",
    properties: {
      chief_complaint: {
        type: "string",
        description: "Patient's primary reason for the visit, brief clinical phrasing.",
      },
      vitals: {
        type: "object",
        properties: {
          bp: {
            type: ["string", "null"],
            description: 'Blood pressure as "systolic/diastolic" mmHg, e.g. "128/82". Null if not stated.',
          },
          hr: {
            type: ["integer", "null"],
            description: "Heart rate in bpm. Null if not stated.",
          },
          temp_f: {
            type: ["number", "null"],
            description: "Temperature in Fahrenheit. Null if not stated.",
          },
          spo2: {
            type: ["integer", "null"],
            description: "SpO2 oxygen saturation percent. Null if not stated.",
          },
        },
        required: ["bp", "hr", "temp_f", "spo2"],
      },
      medications: {
        type: "array",
        description:
          "Medications discussed (existing, started, stopped, or changed). One object per drug.",
        items: {
          type: "object",
          properties: {
            name: { type: "string", description: "Generic or brand name." },
            dose: {
              type: ["string", "null"],
              description: 'e.g. "10 mg", "500 mg/5 ml". Null if unstated.',
            },
            frequency: {
              type: ["string", "null"],
              description: 'e.g. "BID", "twice daily", "as needed". Null if unstated.',
            },
            route: {
              type: ["string", "null"],
              description: "PO, IV, IM, topical, inhaled, SL, PR, etc.",
            },
          },
          required: ["name", "dose", "frequency", "route"],
        },
      },
      diagnoses: {
        type: "array",
        items: {
          type: "object",
          properties: {
            description: { type: "string" },
            icd10: {
              type: "string",
              description: 'ICD-10-CM code, e.g. "J06.9". Omit unless explicitly stated or strongly implied.',
            },
          },
          required: ["description"],
        },
      },
      plan: {
        type: "array",
        description: "Plan items as concise free-text statements.",
        items: { type: "string" },
      },
      follow_up: {
        type: "object",
        properties: {
          interval_days: {
            type: ["integer", "null"],
            description: "Days until follow-up. Null if not specified.",
          },
          reason: {
            type: ["string", "null"],
          },
        },
        required: ["interval_days", "reason"],
      },
    },
    required: ["chief_complaint", "vitals", "medications", "diagnoses", "plan", "follow_up"],
  },
} as const;
