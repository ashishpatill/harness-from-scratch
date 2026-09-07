import { appendFile, mkdir, readFile, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { ApprovalGate, Message, Model } from "./contracts.ts";
import type { MemoryEvent, MemoryStore } from "./memory.ts";
import { ToolRegistry } from "./tools.ts";

export type RunOptions = {
  task: string;
  model: Model;
  gate: ApprovalGate;
  tools: ToolRegistry;
  transcript: string;
  workspace: string;
  maxSteps?: number;
  /**
   * Default false: wipe transcript and start fresh (teaching demos).
   * When true: append to an existing JSONL, reconstruct messages after the
   * last successful observation, and continue — never re-run a completed tool.
   */
  resume?: boolean;
  /** Optional tiny memory (working / episode / durable). Not a RAG product. */
  memory?: MemoryStore;
  /**
   * Optional live event projection (basic TUI). Called after each journal
   * append with the same object written to JSONL. Does not change proof semantics.
   */
  onEvent?: (event: object) => void;
};

type JournalEvent = {
  event: string;
  task?: string;
  step?: number;
  content?: string;
  [key: string]: unknown;
};

async function event(
  path: string,
  value: object,
  onEvent?: (event: object) => void
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, JSON.stringify(value) + "\n", "utf8");
  onEvent?.(value);
}

async function loadJournal(path: string): Promise<JournalEvent[]> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? (error as { code: string }).code : "";
    if (code === "ENOENT") throw new Error(`resume refused: transcript not found: ${path}`);
    throw error;
  }
  if (!text.trim()) throw new Error("resume refused: empty transcript");
  return text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as JournalEvent);
}

/**
 * Reconstruct loop state from a JSONL journal.
 * Resume is only honest after a completed observation (tool already ran).
 * Terminal stop/failure → refuse. Incomplete mid-step (request/approval
 * without observation) → refuse so we never re-run an allowed write blindly.
 */
export function reconstructForResume(events: JournalEvent[]): {
  task: string;
  messages: Message[];
  nextStep: number;
} {
  if (events.length === 0) throw new Error("resume refused: empty transcript");

  const last = events[events.length - 1]!;
  if (last.event === "stop" || last.event === "failure") {
    throw new Error(`resume refused: transcript already terminal (${last.event})`);
  }

  // Ignore trailing resume markers from a prior continue that crashed early.
  let end = events.length - 1;
  while (end >= 0 && events[end]!.event === "resume") end -= 1;
  if (end < 0) throw new Error("resume refused: no successful observation to continue after");

  const checkpoint = events[end]!;
  if (checkpoint.event !== "observation") {
    throw new Error(
      `resume refused: continue only after a successful observation (last event: ${checkpoint.event})`
    );
  }

  const user = events.find((item) => item.event === "user");
  if (!user || typeof user.task !== "string") {
    throw new Error("resume refused: missing user event");
  }

  const messages: Message[] = [{ role: "user", content: user.task }];
  let maxStep = 0;
  for (const item of events) {
    if (item.event === "observation" && typeof item.content === "string") {
      messages.push({ role: "tool", content: item.content });
    }
    if (typeof item.step === "number" && item.step > maxStep) maxStep = item.step;
  }

  return { task: user.task, messages, nextStep: maxStep + 1 };
}

export async function runAgent(options: RunOptions): Promise<string> {
  const maxSteps = options.maxSteps ?? 3;
  const onEvent = options.onEvent;
  let messages: Message[];
  let startStep = 1;
  let task = options.task;

  if (options.memory) {
    options.memory.loadDurable();
    if (!options.resume) options.memory.clearRunScoped();
  }

  if (options.resume) {
    const prior = await loadJournal(options.transcript);
    const reconstructed = reconstructForResume(prior);
    messages = reconstructed.messages;
    startStep = reconstructed.nextStep;
    task = reconstructed.task;
    await event(
      options.transcript,
      {
        event: "resume",
        fromStep: startStep,
        observationCount: messages.filter((m) => m.role === "tool").length,
        task
      },
      onEvent
    );
  } else {
    await rm(options.transcript, { force: true });
    messages = [{ role: "user", content: options.task }];
    await event(options.transcript, { event: "user", task: options.task }, onEvent);
  }

  try {
    for (let step = startStep; step <= maxSteps; step += 1) {
      const pendingMemory: MemoryEvent[] = [];
      const unsubscribe = options.memory
        ? options.memory.onEvent((memoryEvent) => pendingMemory.push(memoryEvent))
        : () => {};
      let decision;
      try {
        decision = await options.model.decide(messages, options.tools.specs);
      } finally {
        unsubscribe();
      }
      for (const memoryEvent of pendingMemory) {
        await event(options.transcript, { event: "memory", step, ...memoryEvent }, onEvent);
      }
      await event(options.transcript, { event: "model_decision", step, decision }, onEvent);

      if (decision.kind === "stop") {
        const proofPath = resolve(options.workspace, "hello.txt");
        let bytes: Buffer;
        try {
          bytes = await readFile(proofPath);
        } catch {
          throw new Error("missing proof: hello.txt was not created");
        }
        if (!bytes.equals(Buffer.from("ok"))) throw new Error("missing proof: hello.txt bytes are not exactly 'ok'");
        await event(
          options.transcript,
          {
            event: "proof",
            path: proofPath,
            expectedHex: "6f6b",
            actualHex: bytes.toString("hex"),
            exactBytes: true
          },
          onEvent
        );
        await event(options.transcript, { event: "stop", step, answer: decision.answer }, onEvent);
        return decision.answer;
      }

      const toolRequest =
        decision.tool === "write_file"
          ? {
              event: "tool_request",
              step,
              tool: decision.tool,
              path: resolve(options.workspace, decision.arguments.path),
              content: decision.arguments.content
            }
          : {
              event: "tool_request",
              step,
              tool: decision.tool,
              argv: decision.arguments.argv,
              cwd: resolve(options.workspace, decision.arguments.cwd ?? ".")
            };
      await event(options.transcript, toolRequest, onEvent);
      const gate = await options.gate.check(decision);
      await event(options.transcript, { event: "approval", step, result: gate }, onEvent);
      if (gate !== "allow") throw new Error(`approval ${gate}`);
      const observation = await options.tools.call(decision);
      messages.push({ role: "tool", content: observation });
      await event(options.transcript, { event: "observation", step, content: observation }, onEvent);
    }
    throw new Error("model did not stop before maxSteps");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await event(options.transcript, { event: "failure", error: message }, onEvent);
    throw error;
  }
}
