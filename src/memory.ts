/**
 * Tiny teaching memory — three kinds, no RAG.
 *
 * - working: this-run scratch; wiped on every fresh runAgent
 * - episode: this-run notes that survive across steps (same process)
 * - durable: survives process restart when a durablePath file is configured
 *
 * Not a search product. Key lookup only. Kinds stay in separate maps.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export type MemoryKind = "working" | "episode" | "durable";

export type MemoryItem = {
  kind: MemoryKind;
  key: string;
  value: string;
};

export type MemoryEvent = {
  op: "remember" | "recall";
  kind: MemoryKind;
  key: string;
  value?: string;
  found?: boolean;
};

export type MemoryStoreOptions = {
  /** JSON object file for durable items only. Optional for in-process demos. */
  durablePath?: string;
};

const KINDS: MemoryKind[] = ["working", "episode", "durable"];

function emptyBuckets(): Record<MemoryKind, Map<string, string>> {
  return {
    working: new Map(),
    episode: new Map(),
    durable: new Map()
  };
}

export class MemoryStore {
  private readonly buckets = emptyBuckets();
  private readonly durablePath: string | undefined;
  private readonly listeners: Array<(event: MemoryEvent) => void> = [];
  private loaded = false;

  constructor(options: MemoryStoreOptions = {}) {
    this.durablePath = options.durablePath;
  }

  onEvent(listener: (event: MemoryEvent) => void): () => void {
    this.listeners.push(listener);
    return () => {
      const index = this.listeners.indexOf(listener);
      if (index >= 0) this.listeners.splice(index, 1);
    };
  }

  /** Load durable map from disk once (idempotent). Fresh runs still wipe working/episode. */
  loadDurable(): void {
    if (this.loaded) return;
    this.loaded = true;
    if (!this.durablePath) return;
    try {
      const text = readFileSync(this.durablePath, "utf8");
      const parsed = JSON.parse(text) as Record<string, string>;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [key, value] of Object.entries(parsed)) {
          if (typeof value === "string") this.buckets.durable.set(key, value);
        }
      }
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? (error as { code: string }).code : "";
      if (code !== "ENOENT") throw error;
    }
  }

  /** Wipe working + episode (fresh run). Durable stays unless explicitly cleared. */
  clearRunScoped(): void {
    this.buckets.working.clear();
    this.buckets.episode.clear();
  }

  clear(kind?: MemoryKind): void {
    if (kind) {
      this.buckets[kind].clear();
      if (kind === "durable") this.persistDurable();
      return;
    }
    for (const k of KINDS) this.buckets[k].clear();
    this.persistDurable();
  }

  remember(kind: MemoryKind, key: string, value: string): MemoryItem {
    assertKind(kind);
    assertKey(key);
    if (typeof value !== "string") throw new Error("memory value must be a string");
    this.buckets[kind].set(key, value);
    const item: MemoryItem = { kind, key, value };
    this.emit({ op: "remember", kind, key, value });
    if (kind === "durable") this.persistDurable();
    return item;
  }

  recall(kind: MemoryKind, key: string): MemoryItem | undefined {
    assertKind(kind);
    assertKey(key);
    const value = this.buckets[kind].get(key);
    const found = value !== undefined;
    this.emit({ op: "recall", kind, key, value, found });
    return found ? { kind, key, value: value! } : undefined;
  }

  list(kind: MemoryKind): MemoryItem[] {
    assertKind(kind);
    return [...this.buckets[kind].entries()].map(([key, value]) => ({ kind, key, value }));
  }

  private emit(event: MemoryEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  private persistDurable(): void {
    if (!this.durablePath) return;
    const object: Record<string, string> = {};
    for (const [key, value] of this.buckets.durable) object[key] = value;
    mkdirSync(dirname(this.durablePath), { recursive: true });
    writeFileSync(this.durablePath, JSON.stringify(object, null, 2) + "\n", "utf8");
  }
}

function assertKind(kind: string): asserts kind is MemoryKind {
  if (kind !== "working" && kind !== "episode" && kind !== "durable") {
    throw new Error(`unknown memory kind: ${kind}`);
  }
}

function assertKey(key: string): void {
  if (typeof key !== "string" || key.length === 0) {
    throw new Error("memory key must be a non-empty string");
  }
}
