"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { api, pct, usd, shortHash, type CaseRow, type RunRow } from "@/lib/api";

const FIELDS = [
  { key: "chief_complaint", label: "Chief complaint" },
  { key: "vitals", label: "Vitals" },
  { key: "medications", label: "Medications", f1: true },
  { key: "diagnoses", label: "Diagnoses", f1: true },
  { key: "plan", label: "Plan", f1: true },
  { key: "follow_up", label: "Follow-up" },
] as const;

interface CaseScores {
  meanF1?: number;
  chief_complaint?: number;
  vitals?: number;
  medications?: { f1: number };
  diagnoses?: { f1: number };
  plan?: { f1: number };
  follow_up?: number;
}

function fieldF1(s: CaseScores | null | undefined, key: string, isF1Type: boolean): number | null {
  if (!s) return null;
  const v = (s as Record<string, unknown>)[key];
  if (isF1Type) return (v as { f1?: number } | undefined)?.f1 ?? null;
  return (v as number | null | undefined) ?? null;
}

export default function ComparePage() {
  const [runs, setRuns] = useState<RunRow[]>([]);
  const [a, setA] = useState<string>("");
  const [b, setB] = useState<string>("");
  const [data, setData] = useState<{
    a: RunRow;
    b: RunRow;
    perCase: Array<{ transcriptId: string; a: CaseRow | null; b: CaseRow | null }>;
  } | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api
      .listRuns()
      .then((r) => {
        const completed = r.runs.filter((x) => x.status === "completed");
        setRuns(completed);
        if (completed.length >= 2 && !a && !b) {
          // Default to two latest runs of different strategies, if possible.
          const byStrat = new Map<string, RunRow>();
          for (const c of completed) if (!byStrat.has(c.strategy)) byStrat.set(c.strategy, c);
          const ks = Array.from(byStrat.values());
          if (ks.length >= 2) {
            setA(ks[0]!.id);
            setB(ks[1]!.id);
          } else {
            setA(completed[0]!.id);
            setB(completed[1]!.id);
          }
        }
      })
      .catch((e) => setErr(e.message));
  }, [a, b]);

  useEffect(() => {
    if (a && b) {
      api
        .compare(a, b)
        .then(setData)
        .catch((e) => setErr(e.message));
    }
  }, [a, b]);

  const winner = useMemo(() => {
    if (!data?.a.aggregate || !data?.b.aggregate) return null;
    const out: Record<string, "a" | "b" | "tie"> = {};
    for (const f of FIELDS) {
      const av = data.a.aggregate.fields[f.key];
      const bv = data.b.aggregate.fields[f.key];
      const diff = av - bv;
      out[f.key] = Math.abs(diff) < 0.005 ? "tie" : diff > 0 ? "a" : "b";
    }
    out.meanF1 =
      Math.abs(data.a.aggregate.meanF1 - data.b.aggregate.meanF1) < 0.005
        ? "tie"
        : data.a.aggregate.meanF1 > data.b.aggregate.meanF1
          ? "a"
          : "b";
    return out;
  }, [data]);

  return (
    <main className="container mx-auto max-w-6xl px-4 py-6 space-y-6">
      <div>
        <h1 className="text-xl font-semibold">Compare runs</h1>
        <p className="text-sm text-muted-foreground">
          Side-by-side per-field deltas with a clear winner per field. The most useful screen for
          deciding which prompt to ship.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <RunPicker label="Run A" runs={runs} value={a} onChange={setA} />
        <RunPicker label="Run B" runs={runs} value={b} onChange={setB} />
      </div>

      {err && <div className="text-red-500">{err}</div>}

      {data && winner && (
        <>
          <div className="grid grid-cols-2 gap-3">
            <RunSummary run={data.a} side="A" winner={winner.meanF1 === "a"} />
            <RunSummary run={data.b} side="B" winner={winner.meanF1 === "b"} />
          </div>

          <div>
            <h2 className="font-medium mb-2">Per-field winner</h2>
            <div className="rounded-md border overflow-hidden">
              <table className="w-full text-sm">
                <thead className="bg-muted text-left">
                  <tr>
                    <th className="px-3 py-2">Field</th>
                    <th className="px-3 py-2 text-right">A</th>
                    <th className="px-3 py-2 text-right">B</th>
                    <th className="px-3 py-2 text-right">Δ (A − B)</th>
                    <th className="px-3 py-2">Winner</th>
                    <th className="px-3 py-2 w-1/3">Visual</th>
                  </tr>
                </thead>
                <tbody>
                  {FIELDS.map((f) => {
                    const av = data.a.aggregate?.fields[f.key] ?? 0;
                    const bv = data.b.aggregate?.fields[f.key] ?? 0;
                    const w = winner[f.key];
                    return (
                      <tr key={f.key} className="border-t">
                        <td className="px-3 py-2 font-medium">{f.label}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{pct(av)}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{pct(bv)}</td>
                        <td
                          className={`px-3 py-2 text-right tabular-nums ${
                            av - bv > 0
                              ? "text-green-600 dark:text-green-400"
                              : av - bv < 0
                                ? "text-red-600 dark:text-red-400"
                                : ""
                          }`}
                        >
                          {av - bv > 0 ? "+" : ""}
                          {((av - bv) * 100).toFixed(1)} pp
                        </td>
                        <td className="px-3 py-2">
                          <WinnerBadge winner={w} />
                        </td>
                        <td className="px-3 py-2">
                          <DeltaBars av={av} bv={bv} />
                        </td>
                      </tr>
                    );
                  })}
                  <tr className="border-t bg-muted/30 font-medium">
                    <td className="px-3 py-2">Mean F1</td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {pct(data.a.aggregate?.meanF1)}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {pct(data.b.aggregate?.meanF1)}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {(((data.a.aggregate?.meanF1 ?? 0) - (data.b.aggregate?.meanF1 ?? 0)) * 100).toFixed(1)} pp
                    </td>
                    <td className="px-3 py-2">
                      <WinnerBadge winner={winner.meanF1} />
                    </td>
                    <td className="px-3 py-2">
                      <DeltaBars
                        av={data.a.aggregate?.meanF1 ?? 0}
                        bv={data.b.aggregate?.meanF1 ?? 0}
                      />
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <div>
            <h2 className="font-medium mb-2">Per-case mean F1 deltas</h2>
            <p className="text-xs text-muted-foreground mb-2">
              Cases where A and B disagree most — high-leverage cases for prompt iteration.
            </p>
            <div className="overflow-x-auto rounded-md border">
              <table className="w-full text-sm">
                <thead className="bg-muted text-left">
                  <tr>
                    <th className="px-3 py-2">Transcript</th>
                    <th className="px-3 py-2 text-right">A F1</th>
                    <th className="px-3 py-2 text-right">B F1</th>
                    <th className="px-3 py-2 text-right">Δ</th>
                  </tr>
                </thead>
                <tbody>
                  {[...data.perCase]
                    .map((c) => {
                      const aF1 = (c.a?.scores as CaseScores | null)?.meanF1 ?? null;
                      const bF1 = (c.b?.scores as CaseScores | null)?.meanF1 ?? null;
                      return { ...c, aF1, bF1, delta: (aF1 ?? 0) - (bF1 ?? 0) };
                    })
                    .sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta))
                    .slice(0, 12)
                    .map((c) => (
                      <tr key={c.transcriptId} className="border-t">
                        <td className="px-3 py-2 font-mono">
                          <span className="space-x-2">
                            {c.a && (
                              <Link
                                className="hover:underline"
                                href={`/runs/${data.a.id}/cases/${c.a.id}`}
                              >
                                A
                              </Link>
                            )}
                            {c.b && (
                              <Link
                                className="hover:underline"
                                href={`/runs/${data.b.id}/cases/${c.b.id}`}
                              >
                                B
                              </Link>
                            )}
                            <span>{c.transcriptId}</span>
                          </span>
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">{pct(c.aF1)}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{pct(c.bF1)}</td>
                        <td
                          className={`px-3 py-2 text-right tabular-nums ${
                            c.delta > 0
                              ? "text-green-600 dark:text-green-400"
                              : c.delta < 0
                                ? "text-red-600 dark:text-red-400"
                                : ""
                          }`}
                        >
                          {c.delta > 0 ? "+" : ""}
                          {(c.delta * 100).toFixed(1)} pp
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </main>
  );
}

function RunPicker({
  label,
  runs,
  value,
  onChange,
}: {
  label: string;
  runs: RunRow[];
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <label className="block text-sm">
      <span className="block mb-1">{label}</span>
      <select
        className="w-full rounded-md border bg-transparent px-2 py-1.5"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">Select run…</option>
        {runs.map((r) => (
          <option key={r.id} value={r.id}>
            {r.strategy} · {shortHash(r.promptHash)} · {pct(r.aggregate?.meanF1)} · {r.id.slice(0, 6)}
          </option>
        ))}
      </select>
    </label>
  );
}

function RunSummary({ run, side, winner }: { run: RunRow; side: "A" | "B"; winner: boolean }) {
  return (
    <div className={`rounded-md border p-3 ${winner ? "border-foreground" : ""}`}>
      <div className="flex items-center justify-between">
        <span className="text-xs text-muted-foreground">Run {side}</span>
        {winner && (
          <span className="text-xs px-2 py-0.5 rounded-full bg-foreground text-background">
            Higher mean F1
          </span>
        )}
      </div>
      <div className="text-lg font-medium">
        {run.strategy} <span className="text-sm font-normal text-muted-foreground">{run.model}</span>
      </div>
      <div className="text-xs text-muted-foreground font-mono">
        prompt {shortHash(run.promptHash)} · {run.id.slice(0, 8)}
      </div>
      <div className="mt-2 text-2xl font-semibold">{pct(run.aggregate?.meanF1)}</div>
      <div className="mt-1 text-xs text-muted-foreground">
        {run.aggregate?.cases ?? 0} cases · {usd(run.totals?.costUsd)} ·{" "}
        {run.totals?.wallTimeMs ? `${(run.totals.wallTimeMs / 1000).toFixed(1)}s` : "—"} ·{" "}
        cache {pct(run.totals?.cacheHitRate)}
      </div>
    </div>
  );
}

function WinnerBadge({ winner }: { winner: "a" | "b" | "tie" | undefined }) {
  if (winner === "tie") return <span className="text-xs text-muted-foreground">tie</span>;
  if (winner === "a")
    return (
      <span className="text-xs px-2 py-0.5 rounded-full bg-green-500/20 text-green-700 dark:text-green-300">
        A wins
      </span>
    );
  if (winner === "b")
    return (
      <span className="text-xs px-2 py-0.5 rounded-full bg-blue-500/20 text-blue-700 dark:text-blue-300">
        B wins
      </span>
    );
  return null;
}

function DeltaBars({ av, bv }: { av: number; bv: number }) {
  const max = Math.max(av, bv, 0.001);
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2">
        <span className="w-3 text-xs text-green-600 dark:text-green-400">A</span>
        <div className="flex-1 h-2 bg-muted rounded-full overflow-hidden">
          <div className="h-full bg-green-500" style={{ width: `${(av / max) * 100}%` }} />
        </div>
      </div>
      <div className="flex items-center gap-2">
        <span className="w-3 text-xs text-blue-600 dark:text-blue-400">B</span>
        <div className="flex-1 h-2 bg-muted rounded-full overflow-hidden">
          <div className="h-full bg-blue-500" style={{ width: `${(bv / max) * 100}%` }} />
        </div>
      </div>
    </div>
  );
}
