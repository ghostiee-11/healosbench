"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api, pct, usd, shortHash, type RunRow } from "@/lib/api";

export default function RunsListPage() {
  const [runs, setRuns] = useState<RunRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const tick = () =>
      api
        .listRuns()
        .then((r) => alive && setRuns(r.runs))
        .catch((e) => alive && setErr(e.message))
        .finally(() => alive && setLoading(false));
    tick();
    const id = setInterval(tick, 2000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  return (
    <main className="container mx-auto max-w-6xl px-4 py-6">
      <div className="flex items-center justify-between mb-4">
        <div>
          <h1 className="text-xl font-semibold">Runs</h1>
          <p className="text-sm text-muted-foreground">
            Each run = one (strategy, model, prompt hash) sweep over the dataset.
          </p>
        </div>
        <Link
          href="/runs/new"
          className="px-3 py-1.5 rounded-md border text-sm hover:bg-accent"
        >
          + New run
        </Link>
      </div>

      {err && <div className="text-red-500 mb-3">{err}</div>}
      {loading && runs.length === 0 && <div>Loading…</div>}

      <div className="overflow-x-auto rounded-md border">
        <table className="w-full text-sm">
          <thead className="bg-muted text-left">
            <tr>
              <th className="px-3 py-2">Run</th>
              <th className="px-3 py-2">Strategy</th>
              <th className="px-3 py-2">Model</th>
              <th className="px-3 py-2">Prompt</th>
              <th className="px-3 py-2 text-right">Cases</th>
              <th className="px-3 py-2 text-right">F1</th>
              <th className="px-3 py-2 text-right">Schema bad</th>
              <th className="px-3 py-2 text-right">Halluc.</th>
              <th className="px-3 py-2 text-right">Cache</th>
              <th className="px-3 py-2 text-right">Cost</th>
              <th className="px-3 py-2 text-right">Wall</th>
              <th className="px-3 py-2">Status</th>
            </tr>
          </thead>
          <tbody>
            {runs.map((r) => (
              <tr key={r.id} className="border-t hover:bg-accent/30">
                <td className="px-3 py-2 font-mono">
                  <Link className="hover:underline" href={`/runs/${r.id}`}>
                    {r.id.slice(0, 8)}
                  </Link>
                </td>
                <td className="px-3 py-2">{r.strategy}</td>
                <td className="px-3 py-2 text-xs">{r.model}</td>
                <td className="px-3 py-2 font-mono text-xs">{shortHash(r.promptHash)}</td>
                <td className="px-3 py-2 text-right">{r.aggregate?.cases ?? "—"}</td>
                <td className="px-3 py-2 text-right font-medium">{pct(r.aggregate?.meanF1)}</td>
                <td className="px-3 py-2 text-right">{pct(r.aggregate?.schemaInvalidRate)}</td>
                <td className="px-3 py-2 text-right">{pct(r.aggregate?.hallucinationRate)}</td>
                <td className="px-3 py-2 text-right">{pct(r.totals?.cacheHitRate)}</td>
                <td className="px-3 py-2 text-right">{usd(r.totals?.costUsd)}</td>
                <td className="px-3 py-2 text-right">
                  {r.totals?.wallTimeMs ? `${(r.totals.wallTimeMs / 1000).toFixed(1)}s` : "—"}
                </td>
                <td className="px-3 py-2">
                  <span
                    className={`inline-block px-2 py-0.5 rounded-full text-xs ${
                      r.status === "completed"
                        ? "bg-green-500/20 text-green-700 dark:text-green-300"
                        : r.status === "running"
                          ? "bg-blue-500/20 text-blue-700 dark:text-blue-300"
                          : r.status === "failed"
                            ? "bg-red-500/20 text-red-700 dark:text-red-300"
                            : "bg-muted text-muted-foreground"
                    }`}
                  >
                    {r.status}
                  </span>
                </td>
              </tr>
            ))}
            {runs.length === 0 && !loading && (
              <tr>
                <td colSpan={12} className="px-3 py-6 text-center text-muted-foreground">
                  No runs yet — start one from "New run" or via the CLI.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </main>
  );
}
