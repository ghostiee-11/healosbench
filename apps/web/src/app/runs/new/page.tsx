"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/lib/api";

export default function NewRunPage() {
  const router = useRouter();
  const [strategy, setStrategy] = useState<"zero_shot" | "few_shot" | "cot">("cot");
  const [model, setModel] = useState("claude-haiku-4-5-20251001");
  const [limit, setLimit] = useState<number | "">("");
  const [costCap, setCostCap] = useState<number | "">(1.0);
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit() {
    setSubmitting(true);
    setErr(null);
    try {
      const r = await api.startRun({
        strategy,
        model,
        datasetFilter: limit ? { limit: Number(limit) } : undefined,
        costCapUsd: costCap === "" ? undefined : Number(costCap),
      });
      router.push(`/runs/${r.runId}`);
    } catch (e) {
      setErr((e as Error).message);
      setSubmitting(false);
    }
  }

  return (
    <main className="container mx-auto max-w-xl px-4 py-6 space-y-4">
      <h1 className="text-xl font-semibold">Start a new run</h1>
      <p className="text-sm text-muted-foreground">
        Server projects the cost first. If it exceeds the cap, the run is refused before any LLM call.
      </p>

      <label className="block text-sm">
        <span className="block mb-1">Strategy</span>
        <select
          className="w-full rounded-md border bg-transparent px-2 py-1.5"
          value={strategy}
          onChange={(e) => setStrategy(e.target.value as typeof strategy)}
        >
          <option value="zero_shot">zero_shot</option>
          <option value="few_shot">few_shot</option>
          <option value="cot">cot</option>
        </select>
      </label>

      <label className="block text-sm">
        <span className="block mb-1">Model</span>
        <input
          className="w-full rounded-md border bg-transparent px-2 py-1.5 font-mono text-xs"
          value={model}
          onChange={(e) => setModel(e.target.value)}
        />
      </label>

      <label className="block text-sm">
        <span className="block mb-1">Limit (optional, # of cases)</span>
        <input
          className="w-full rounded-md border bg-transparent px-2 py-1.5"
          type="number"
          placeholder="all 50"
          value={limit}
          onChange={(e) => setLimit(e.target.value === "" ? "" : Number(e.target.value))}
        />
      </label>

      <label className="block text-sm">
        <span className="block mb-1">Cost cap (USD)</span>
        <input
          className="w-full rounded-md border bg-transparent px-2 py-1.5"
          type="number"
          step="0.05"
          value={costCap}
          onChange={(e) => setCostCap(e.target.value === "" ? "" : Number(e.target.value))}
        />
      </label>

      {err && <div className="text-red-500 text-sm">{err}</div>}

      <button
        onClick={submit}
        disabled={submitting}
        className="px-4 py-2 rounded-md bg-foreground text-background hover:opacity-90 disabled:opacity-50"
      >
        {submitting ? "Starting…" : "Start run"}
      </button>
    </main>
  );
}
