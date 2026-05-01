import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Resolve the data/ directory relative to repo root regardless of where the process started.
 * Walk up from cwd until we find data/schema.json.
 */
export function findDataDir(): string {
  let dir = process.cwd();
  for (let i = 0; i < 6; i++) {
    try {
      readFileSync(join(dir, "data", "schema.json"), "utf8");
      return join(dir, "data");
    } catch {
      // climb
    }
    const parent = join(dir, "..");
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error("Could not find data/ directory (looking for data/schema.json)");
}

let cachedDataDir: string | null = null;
function dataDir(): string {
  if (!cachedDataDir) cachedDataDir = findDataDir();
  return cachedDataDir;
}

export function loadJsonSchema(): object {
  return JSON.parse(readFileSync(join(dataDir(), "schema.json"), "utf8"));
}

export interface DatasetCase {
  id: string; // e.g. "case_001"
  transcript: string;
  gold: unknown;
}

export function listCaseIds(): string[] {
  const files = readdirSync(join(dataDir(), "transcripts"));
  return files
    .filter((f) => f.endsWith(".txt"))
    .map((f) => f.replace(/\.txt$/, ""))
    .sort();
}

export function loadCase(id: string): DatasetCase {
  const transcript = readFileSync(join(dataDir(), "transcripts", `${id}.txt`), "utf8");
  const gold = JSON.parse(readFileSync(join(dataDir(), "gold", `${id}.json`), "utf8"));
  return { id, transcript, gold };
}

export function loadCases(filter?: { only?: string[]; limit?: number }): DatasetCase[] {
  let ids = listCaseIds();
  if (filter?.only?.length) {
    const set = new Set(filter.only);
    ids = ids.filter((id) => set.has(id));
  }
  if (filter?.limit) ids = ids.slice(0, filter.limit);
  return ids.map(loadCase);
}
