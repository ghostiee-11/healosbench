"use client";
import Link from "next/link";
import { use, useEffect, useState } from "react";
import { api, pct, usd, shortHash, type CaseRow, type RunRow, type PromptVersionRow } from "@/lib/api";

interface CaseScores {
  meanF1?: number;
  chief_complaint?: number;
  vitals?: number;
  medications?: { f1: number };
  diagnoses?: { f1: number };
  plan?: { f1: number };
  follow_up?: number;
}

export default function RunDetailPage(props: { params: Promise<{ id: string }> }) {
  const { id } = use(props.params);
  const [run, setRun] = useState<RunRow | null>(null);
  const [cases, setCases] = useState<CaseRow[]>([]);
  const [prompt, setPrompt] = useState<PromptVersionRow | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [showPrompt, setShowPrompt] = useState(false);

  useEffect(() => {
    let alive = true;
    const tick = () =>
      api
        .getRun(id)
        .then((r) => {
          if (!alive) return;
          setRun(r.run);
          setCases(r.cases);
          setPrompt(r.prompt);
        })
        .catch((e) => alive && setErr(e.message));
    tick();
    const interval = setInterval(() => {
      if (run?.status !== "completed") tick();
    }, 2000);
    return () => {
      alive = false;
      clearInterval(interval);
    };
  }, [id, run?.status]);

  if (err) return <div className="p-6 text-red-500">{err}</div>;
  if (!run) return <div className="p-6">Loading…</div>;

  const agg = run.aggregate;
  const totals = run.totals;

  return (
    <main className="container mx-auto max-w-6xl px-4 py-6 space-y-6">
      <div>
        <Link href="/" className="text-sm text-muted-foreground hover:underline">
          ← All runs
        </Link>
        <h1 className="text-xl font-semibold mt-2">
          {run.strategy} · <span className="text-muted-foreground font-normal">{run.model}</span>
        </h1>
        <p className="text-xs text-muted-foreground font-mono">
          run id {run.id} · prompt {shortHash(run.promptHash)} · {run.status}
        </p>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Stat label="Mean F1" value={pct(agg?.meanF1)} highlight />
        <Stat label="Schema invalid" value={pct(agg?.schemaInvalidRate)} />
        <Stat label="Hallucination rate" value={pct(agg?.hallucinationRate)} />
        <Stat label="Cases" value={String(agg?.cases ?? cases.length)} />
        <Stat label="Cost" value={usd(totals?.costUsd)} />
        <Stat
          label="Wall time"
          value={totals?.wallTimeMs ? `${(totals.wallTimeMs / 1000).toFixed(1)}s` : "—"}
        />
        <Stat label="Cache hit" value={pct(totals?.cacheHitRate)} />
        <Stat
          label="Tokens (in / out)"
          value={`${totals?.tokens.input ?? 0} / ${totals?.tokens.output ?? 0}`}
        />
      </div>

      <div>
        <h2 className="font-medium mb-2">Per-field F1</h2>
        <FieldBars fields={agg?.fields} />
      </div>

      {prompt && (
        <div className="rounded-md border">
          <button
            className="w-full px-4 py-2 text-left text-sm hover:bg-accent flex items-center justify-between"
            onClick={() => setShowPrompt((s) => !s)}
          >
            <span className="font-medium">Prompt content (hash {shortHash(run.promptHash)})</span>
            <span>{showPrompt ? "▼" : "▶"}</span>
          </button>
          {showPrompt && (
            <pre className="px-4 py-3 text-xs overflow-x-auto whitespace-pre-wrap border-t bg-muted/30">
              {prompt.system}
            </pre>
          )}
        </div>
      )}

      <div>
        <h2 className="font-medium mb-2">Cases</h2>
        <div className="overflow-x-auto rounded-md border">
          <table className="w-full text-sm">
            <thead className="bg-muted text-left">
              <tr>
                <th className="px-3 py-2">Transcript</th>
                <th className="px-3 py-2 text-right">F1</th>
                <th className="px-3 py-2 text-right">CC</th>
                <th className="px-3 py-2 text-right">Vitals</th>
                <th className="px-3 py-2 text-right">Meds</th>
                <th className="px-3 py-2 text-right">Dx</th>
                <th className="px-3 py-2 text-right">Plan</th>
                <th className="px-3 py-2 text-right">F/U</th>
                <th className="px-3 py-2 text-right">Halluc.</th>
                <th className="px-3 py-2 text-right">Atts</th>
                <th className="px-3 py-2">Schema</th>
                <th className="px-3 py-2">Status</th>
              </tr>
            </thead>
            <tbody>
              {cases.map((c) => {
                const s = (c.scores ?? {}) as CaseScores;
                return (
                  <tr key={c.id} className="border-t hover:bg-accent/30">
                    <td className="px-3 py-2 font-mono">
                      <Link href={`/runs/${run.id}/cases/${c.id}`} className="hover:underline">
                        {c.transcriptId}
                      </Link>
                    </td>
                    <td className="px-3 py-2 text-right font-medium">{pct(s.meanF1)}</td>
                    <td className="px-3 py-2 text-right">{pct(s.chief_complaint)}</td>
                    <td className="px-3 py-2 text-right">{pct(s.vitals)}</td>
                    <td className="px-3 py-2 text-right">{pct(s.medications?.f1)}</td>
                    <td className="px-3 py-2 text-right">{pct(s.diagnoses?.f1)}</td>
                    <td className="px-3 py-2 text-right">{pct(s.plan?.f1)}</td>
                    <td className="px-3 py-2 text-right">{pct(s.follow_up)}</td>
                    <td className="px-3 py-2 text-right">{c.hallucinations?.length ?? 0}</td>
                    <td className="px-3 py-2 text-right">{c.attempts}</td>
                    <td className="px-3 py-2">
                      {c.schemaValid === true ? "✓" : c.schemaValid === false ? "✗" : "—"}
                    </td>
                    <td className="px-3 py-2">{c.status}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </main>
  );
}

function Stat({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <div className={`rounded-md border px-3 py-2 ${highlight ? "border-foreground" : ""}`}>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`mt-1 ${highlight ? "text-2xl font-semibold" : "text-lg"}`}>{value}</div>
    </div>
  );
}

function FieldBars({ fields }: { fields?: Record<string, number> }) {
  if (!fields) return <div className="text-sm text-muted-foreground">No data yet.</div>;
  const entries: Array<[string, number]> = [
    ["Chief complaint", fields.chief_complaint ?? 0],
    ["Vitals", fields.vitals ?? 0],
    ["Medications", fields.medications ?? 0],
    ["Diagnoses", fields.diagnoses ?? 0],
    ["Plan", fields.plan ?? 0],
    ["Follow-up", fields.follow_up ?? 0],
  ];
  return (
    <div className="space-y-2">
      {entries.map(([k, v]) => (
        <div key={k} className="grid grid-cols-[140px_1fr_60px] items-center gap-3">
          <span className="text-sm">{k}</span>
          <div className="h-3 rounded-full bg-muted overflow-hidden">
            <div
              className="h-full bg-foreground"
              style={{ width: `${Math.max(v * 100, 2)}%` }}
            />
          </div>
          <span className="text-sm tabular-nums text-right">{(v * 100).toFixed(1)}%</span>
        </div>
      ))}
    </div>
  );
}
