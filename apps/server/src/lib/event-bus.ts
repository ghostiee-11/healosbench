import type { RunEvent } from "@test-evals/shared";

/**
 * In-memory pub/sub keyed by runId. The Hono SSE route subscribes; the runner publishes.
 * Events are not persisted — if a client connects mid-run it gets only future events
 * (the case-result table is the source of truth for "what's already done").
 */
type Listener = (e: RunEvent) => void;

const listeners = new Map<string, Set<Listener>>();

export function publish(runId: string, event: RunEvent) {
  const set = listeners.get(runId);
  if (!set) return;
  for (const l of set) {
    try {
      l(event);
    } catch {
      /* ignore subscriber errors */
    }
  }
}

export function subscribe(runId: string, l: Listener): () => void {
  let set = listeners.get(runId);
  if (!set) {
    set = new Set();
    listeners.set(runId, set);
  }
  set.add(l);
  return () => {
    set!.delete(l);
    if (set!.size === 0) listeners.delete(runId);
  };
}
