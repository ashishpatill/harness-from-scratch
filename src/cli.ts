import { mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import type { ApprovalGate, GateResult, Model } from "./contracts.ts";
import { createReadlineAsk, FixedGate, InteractiveGate } from "./gate.ts";
import { runAgent } from "./harness.ts";
import { MemoryStore } from "./memory.ts";
import { FakeModel, type FakeMode } from "./model.ts";
import { clientFromEnv } from "./openaiCompatible.ts";
import { ToolRegistry } from "./tools.ts";
import { EventProjector } from "./tui.ts";

const scenario = process.argv[2] ?? "allow";
const root = resolve(import.meta.dirname, "..");
const workspace = resolve(root, "workspace");
const fixtureInterrupted = resolve(root, "test/fixtures/interrupted-after-observation.jsonl");
const durablePath = resolve(workspace, ".memory/durable.json");

let transcriptName = scenario === "live" ? "live-allow" : scenario;
if (scenario === "resume") transcriptName = "resume";
if (scenario === "tui") transcriptName = "tui";
const transcript = resolve(root, `transcripts/${transcriptName}.jsonl`);

const isResume = scenario === "resume";
const isMemory = scenario === "memory";
const isTui = scenario === "tui";

if (!isResume) {
  await rm(resolve(workspace, "hello.txt"), { force: true });
  await rm(resolve(workspace, "ran.txt"), { force: true });
}

let model: Model;
let gate: ApprovalGate;
let memory: MemoryStore | undefined;
let onEvent: ((event: object) => void) | undefined;

if (scenario === "live") {
  const client = clientFromEnv();
  if (!client) {
    console.log("live skipped: OPENAI_API_KEY (or OPENROUTER_API_KEY) not set");
    process.exit(0);
  }
  model = client;
  gate = new FixedGate("allow");
} else if (scenario === "human-allow") {
  // InteractiveGate: TTY prompts the human; piped "y\\n" records transcripts/human-allow.jsonl in CI.
  model = new FakeModel("ok");
  gate = new InteractiveGate(createReadlineAsk());
} else if (isResume) {
  // Resume demo: seed transcripts/resume.jsonl from the interrupted fixture and
  // leave hello.txt already written so proof can pass without re-running write.
  await mkdir(resolve(root, "transcripts"), { recursive: true });
  await mkdir(workspace, { recursive: true });
  const raw = await readFile(fixtureInterrupted, "utf8");
  await writeFile(transcript, raw.replaceAll("WORKSPACE", workspace), "utf8");
  await writeFile(resolve(workspace, "hello.txt"), Buffer.from("ok"));
  model = new FakeModel("ok");
  gate = new FixedGate("allow");
} else if (isMemory) {
  memory = new MemoryStore({ durablePath });
  model = new FakeModel("memory", memory);
  gate = new FixedGate("allow");
} else if (isTui) {
  // Basic TUI: FakeModel allow path with EventProjector onEvent → transcripts/tui.jsonl
  const projector = new EventProjector();
  onEvent = projector.onEvent;
  model = new FakeModel("ok");
  gate = new FixedGate("allow");
} else {
  const fixed: GateResult =
    scenario === "deny" || scenario === "run-deny"
      ? "deny"
      : scenario === "timeout"
        ? "timeout"
        : "allow";
  const modelMode: FakeMode =
    scenario === "model-error"
      ? "error"
      : scenario === "non-stop"
        ? "loop"
        : scenario === "run-allow" || scenario === "run-deny"
          ? "run"
          : "ok";
  model = new FakeModel(modelMode);
  gate = new FixedGate(fixed);
}

const tools = new ToolRegistry(workspace, scenario !== "missing-proof");

const task =
  scenario === "run-allow" || scenario === "run-deny"
    ? "Create hello.txt containing exactly ok by running a command"
    : isMemory
      ? "Remember the proof bytes in episode memory, then create hello.txt containing exactly ok"
      : "Create hello.txt containing exactly ok";

try {
  const answer = await runAgent({
    task,
    model,
    gate,
    tools,
    transcript,
    workspace,
    resume: isResume,
    memory,
    onEvent
  });
  console.log(answer);
  console.log(`transcript=${transcript}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  console.error(`transcript=${transcript}`);
  process.exitCode = 1;
}
