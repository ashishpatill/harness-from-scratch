import type { Decision, Message, Model, ToolSpec } from "./contracts.ts";
import type { MemoryStore } from "./memory.ts";

export type FakeMode = "ok" | "error" | "loop" | "run" | "memory";

/** Writes hello.txt with exact bytes ok via argv-only node -e (no shell). */
export function runCommandThatWritesHello(): { argv: string[]; cwd?: string } {
  return {
    argv: [
      process.execPath,
      "-e",
      "require('node:fs').writeFileSync('hello.txt','ok'); require('node:fs').writeFileSync('ran.txt','1')"
    ]
  };
}

export class FakeModel implements Model {
  private readonly mode: FakeMode;
  private readonly memory: MemoryStore | undefined;

  constructor(mode: FakeMode = "ok", memory?: MemoryStore) {
    this.mode = mode;
    this.memory = memory;
  }

  async decide(messages: Message[], _tools: ToolSpec[]): Promise<Decision> {
    if (this.mode === "error") throw new Error("deterministic model failure");

    if (this.mode === "memory") {
      if (!this.memory) throw new Error("FakeModel memory mode requires a MemoryStore");
      const toolSeen = messages.some((message) => message.role === "tool");
      if (!toolSeen) {
        // Step 1: record a note in episode (and a distinct working scratch), then write using the recalled episode value.
        this.memory.remember("episode", "proof-bytes", "ok");
        this.memory.remember("working", "scratch", "temp-only");
        // Same key, different kind — proves kinds stay distinct.
        this.memory.remember("durable", "proof-bytes", "durable-not-used-for-write");
        const recalled = this.memory.recall("episode", "proof-bytes");
        if (!recalled) throw new Error("memory: episode proof-bytes missing after remember");
        return {
          kind: "tool",
          tool: "write_file",
          arguments: { path: "hello.txt", content: recalled.value }
        };
      }
      // Step 2: later step still sees episode; working is same-run; durable key did not leak into episode.
      const episode = this.memory.recall("episode", "proof-bytes");
      const working = this.memory.recall("working", "scratch");
      const durable = this.memory.recall("durable", "proof-bytes");
      if (!episode || episode.value !== "ok") throw new Error("memory: episode note not available across steps");
      if (!working || working.value !== "temp-only") throw new Error("memory: working scratch lost within run");
      if (!durable || durable.value !== "durable-not-used-for-write") {
        throw new Error("memory: durable kind mixed with episode");
      }
      return {
        kind: "stop",
        answer: `hello.txt contains exactly ${episode.value} (recalled from episode memory)`
      };
    }

    if (this.mode === "run") {
      if (!messages.some((message) => message.role === "tool")) {
        return { kind: "tool", tool: "run_command", arguments: runCommandThatWritesHello() };
      }
      return { kind: "stop", answer: "hello.txt contains exactly ok (via run_command)" };
    }
    if (this.mode === "loop" || !messages.some((message) => message.role === "tool")) {
      return { kind: "tool", tool: "write_file", arguments: { path: "hello.txt", content: "ok" } };
    }
    return { kind: "stop", answer: "hello.txt contains exactly ok" };
  }
}
