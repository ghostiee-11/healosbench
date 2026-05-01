"use client";
import Link from "next/link";
import { use, useEffect, useState } from "react";
import { api, type AttemptRow, type CaseRow } from "@/lib/api";

interface AnthropicUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

interface AnthropicResponse {
  stop_reason?: string;
  content?: Array<{ type: string; text?: string; input?: unknown; name?: string }>;
  usage?: AnthropicUsage;
}

export default function CaseDetailPage(props: {
  params: Promise<{ id: string; caseId: string }>;
}) {
  const { id, caseId } = use(props.params);
  const [caseRow, setCaseRow] = useState<CaseRow | null>(null);
  const [attempts, setAttempts] = useState<AttemptRow[]>([]);
  const [transcript, setTranscript] = useState<string | null>(null);
  const [gold, setGold] = useState<unknown | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api
      .getCase(id, caseId)
      .then((r) => {
        setCaseRow(r.caseResult);
        setAttempts(r.attempts);
        // Pull transcript + gold via static fetch (web has them via the server).
        // We re-use the runs endpoint to keep things simple — server doesn't expose dataset
        // directly, so we read the transcript from /data via Next public assets is not set up.
        // Instead, derive from the request payload (the user message contains the transcript).
        const att = r.attempts[0];
        if (att) {
          const messages = (att.request as { messages?: Array<{ role: string; content: unknown }> }).messages;
          const user0 = messages?.[0];
          if (user0 && typeof user0.content === "string") {
            const m = user0.content.match(/<transcript>\n([\s\S]*?)\n<\/transcript>/);
            if (m) setTranscript(m[1] ?? null);
          }
        }
        // Gold isn't stored in the run record. We embed the prediction-vs-gold diff using
        // the case_result.scores breakdown; full gold view would need a /api/v1/cases/:id
        // dataset endpoint. (See NOTES.md — out of scope for the MVP.)
        setGold(null);
      })
      .catch((e) => setErr(e.message));
  }, [id, caseId]);

  if (err) return <div className="p-6 text-red-500">{err}</div>;
  if (!caseRow) return <div className="p-6">Loading…</div>;

  const pred = caseRow.prediction as Record<string, unknown> | null;

  return (
    <main className="container mx-auto max-w-6xl px-4 py-6 space-y-6">
      <div>
        <Link href={`/runs/${id}`} className="text-sm text-muted-foreground hover:underline">
          ← Run detail
        </Link>
        <h1 className="text-xl font-semibold mt-2 font-mono">{caseRow.transcriptId}</h1>
        <div className="text-xs text-muted-foreground">
          {caseRow.attempts} attempt(s) · schema {caseRow.schemaValid ? "valid" : "invalid"} ·{" "}
          {caseRow.wallTimeMs ? `${(caseRow.wallTimeMs / 1000).toFixed(1)}s` : "—"} ·{" "}
          {caseRow.costUsd ? `$${caseRow.costUsd.toFixed(4)}` : "—"}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-md border">
          <div className="px-3 py-2 border-b font-medium text-sm bg-muted/30">Transcript</div>
          <pre className="px-3 py-3 text-xs whitespace-pre-wrap">
            {transcript ?? "(could not extract transcript from request log)"}
          </pre>
        </div>
        <div className="rounded-md border">
          <div className="px-3 py-2 border-b font-medium text-sm bg-muted/30">Prediction</div>
          <pre className="px-3 py-3 text-xs overflow-x-auto">{JSON.stringify(pred, null, 2)}</pre>
        </div>
      </div>

      <ScoreBreakdown scores={caseRow.scores as Record<string, unknown> | null} />

      <Hallucinations hallucs={caseRow.hallucinations ?? []} />

      <div>
        <h2 className="font-medium mb-2">LLM trace ({attempts.length} attempt{attempts.length === 1 ? "" : "s"})</h2>
        <div className="space-y-3">
          {attempts.map((a) => (
            <AttemptCard key={a.id} a={a} />
          ))}
        </div>
      </div>
    </main>
  );
}

function ScoreBreakdown({ scores }: { scores: Record<string, unknown> | null }) {
  if (!scores) return null;
  const fmt = (v: unknown) => (typeof v === "number" ? `${(v * 100).toFixed(1)}%` : "—");
  const meds = scores.medications as { precision: number; recall: number; f1: number } | undefined;
  const dx = scores.diagnoses as { precision: number; recall: number; f1: number; icd10_bonus: number } | undefined;
  const plan = scores.plan as { precision: number; recall: number; f1: number } | undefined;
  return (
    <div className="rounded-md border">
      <div className="px-3 py-2 border-b font-medium text-sm bg-muted/30">Per-field scores</div>
      <table className="w-full text-sm">
        <tbody>
          <tr className="border-t">
            <td className="px-3 py-2">chief_complaint</td>
            <td className="px-3 py-2 text-right">{fmt(scores.chief_complaint)}</td>
          </tr>
          <tr className="border-t">
            <td className="px-3 py-2">vitals</td>
            <td className="px-3 py-2 text-right">{fmt(scores.vitals)}</td>
          </tr>
          <tr className="border-t">
            <td className="px-3 py-2">
              medications{" "}
              {meds && (
                <span className="text-muted-foreground text-xs">
                  · P {fmt(meds.precision)} · R {fmt(meds.recall)}
                </span>
              )}
            </td>
            <td className="px-3 py-2 text-right">{fmt(meds?.f1)}</td>
          </tr>
          <tr className="border-t">
            <td className="px-3 py-2">
              diagnoses{" "}
              {dx && (
                <span className="text-muted-foreground text-xs">
                  · P {fmt(dx.precision)} · R {fmt(dx.recall)} · ICD bonus {fmt(dx.icd10_bonus)}
                </span>
              )}
            </td>
            <td className="px-3 py-2 text-right">{fmt(dx?.f1)}</td>
          </tr>
          <tr className="border-t">
            <td className="px-3 py-2">
              plan{" "}
              {plan && (
                <span className="text-muted-foreground text-xs">
                  · P {fmt(plan.precision)} · R {fmt(plan.recall)}
                </span>
              )}
            </td>
            <td className="px-3 py-2 text-right">{fmt(plan?.f1)}</td>
          </tr>
          <tr className="border-t">
            <td className="px-3 py-2">follow_up</td>
            <td className="px-3 py-2 text-right">{fmt(scores.follow_up)}</td>
          </tr>
          <tr className="border-t font-medium bg-muted/30">
            <td className="px-3 py-2">mean F1</td>
            <td className="px-3 py-2 text-right">{fmt(scores.meanF1)}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function Hallucinations({
  hallucs,
}: {
  hallucs: Array<{ path: string; value: string; reason: string }>;
}) {
  if (hallucs.length === 0)
    return (
      <div className="rounded-md border px-3 py-2 text-sm text-muted-foreground">
        No flagged hallucinations.
      </div>
    );
  return (
    <div className="rounded-md border">
      <div className="px-3 py-2 border-b font-medium text-sm bg-muted/30">
        Flagged hallucinations ({hallucs.length})
      </div>
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-muted-foreground">
          <tr>
            <th className="px-3 py-1">Path</th>
            <th className="px-3 py-1">Value</th>
            <th className="px-3 py-1">Reason</th>
          </tr>
        </thead>
        <tbody>
          {hallucs.map((h, i) => (
            <tr key={i} className="border-t">
              <td className="px-3 py-1 font-mono text-xs">{h.path}</td>
              <td className="px-3 py-1">{h.value}</td>
              <td className="px-3 py-1 text-xs text-muted-foreground">{h.reason}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function AttemptCard({ a }: { a: AttemptRow }) {
  const [open, setOpen] = useState(false);
  const resp = a.response as AnthropicResponse;
  const text = resp.content?.find((c) => c.type === "text")?.text;
  const tool = resp.content?.find((c) => c.type === "tool_use");
  return (
    <div className="rounded-md border">
      <button
        onClick={() => setOpen((o) => !o)}
        className="w-full px-3 py-2 text-left flex items-center justify-between hover:bg-accent/50"
      >
        <span className="text-sm">
          Attempt #{a.attemptNum} · {a.latencyMs}ms · in {a.tokens.input}, out {a.tokens.output}
          {a.tokens.cache_read > 0 && (
            <span className="ml-2 text-green-600 dark:text-green-400">
              (cache hit {a.tokens.cache_read})
            </span>
          )}
          {a.tokens.cache_write > 0 && (
            <span className="ml-2 text-blue-600 dark:text-blue-400">
              (cache wrote {a.tokens.cache_write})
            </span>
          )}
          {a.schemaErrors ? (
            <span className="ml-2 text-red-600 dark:text-red-400">schema invalid</span>
          ) : (
            <span className="ml-2 text-green-600 dark:text-green-400">schema valid</span>
          )}
        </span>
        <span>{open ? "▼" : "▶"}</span>
      </button>
      {open && (
        <div className="px-3 pb-3 pt-2 border-t space-y-3">
          {text && (
            <div>
              <div className="text-xs text-muted-foreground mb-1">Model text (e.g. CoT scratchpad)</div>
              <pre className="text-xs whitespace-pre-wrap bg-muted/30 p-2 rounded">{text}</pre>
            </div>
          )}
          {tool && (
            <div>
              <div className="text-xs text-muted-foreground mb-1">Tool input</div>
              <pre className="text-xs overflow-x-auto bg-muted/30 p-2 rounded">
                {JSON.stringify(tool.input, null, 2)}
              </pre>
            </div>
          )}
          {a.schemaErrors !== null && a.schemaErrors !== undefined && (
            <div>
              <div className="text-xs text-muted-foreground mb-1">Schema errors</div>
              <pre className="text-xs overflow-x-auto bg-red-500/10 p-2 rounded">
                {JSON.stringify(a.schemaErrors, null, 2)}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
