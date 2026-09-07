import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import test from "node:test";
import { FixedGate, InteractiveGate, scriptedAsk } from "../src/gate.ts";
import { reconstructForResume, runAgent } from "../src/harness.ts";
import { FakeModel } from "../src/model.ts";
import { ToolRegistry } from "../src/tools.ts";
import { MemoryStore } from "../src/memory.ts";
import { EventProjector, projectEvent } from "../src/tui.ts";

const root = resolve(import.meta.dirname, "..");
const command = ["--experimental-strip-types", "src/cli.ts"];
function run(scenario: string, input?: string) {
  return spawnSync(process.execPath, [...command, scenario], {
    cwd: root,
    encoding: "utf8",
    input
  });
}
function events(scenario: string): any[] {
  return readFileSync(resolve(root, `transcripts/${scenario}.jsonl`), "utf8").trim().split("\n").map(JSON.parse);
}

test("allow succeeds with an independently verified exact-byte proof", () => {
  const result = run("allow");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readFileSync(resolve(root, "workspace/hello.txt")), Buffer.from("ok"));
  const transcript = events("allow");
  assert.equal(transcript.at(-1).event, "stop");
  assert.equal(transcript.find((item) => item.event === "approval").result, "allow");
  assert.equal(transcript.find((item) => item.event === "proof").exactBytes, true);
});

test("failure scenarios including non-stop fail nonzero", () => {
  for (const scenario of ["deny", "timeout", "model-error", "missing-proof", "non-stop"]) {
    const result = run(scenario);
    assert.notEqual(result.status, 0, `${scenario} unexpectedly succeeded`);
    assert.equal(events(scenario).at(-1).event, "failure");
  }
});

test("run_command allow succeeds and leaves exact-byte proof", () => {
  const result = run("run-allow");
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.deepEqual(readFileSync(resolve(root, "workspace/hello.txt")), Buffer.from("ok"));
  assert.equal(existsSync(resolve(root, "workspace/ran.txt")), true);
  const transcript = events("run-allow");
  assert.equal(transcript.find((item) => item.event === "tool_request")?.tool, "run_command");
  assert.equal(transcript.find((item) => item.event === "approval")?.result, "allow");
  assert.equal(transcript.find((item) => item.event === "proof")?.exactBytes, true);
  assert.equal(transcript.at(-1).event, "stop");
});

test("run_command deny never runs the process", () => {
  const result = run("run-deny");
  assert.notEqual(result.status, 0, result.stdout);
  assert.equal(existsSync(resolve(root, "workspace/ran.txt")), false);
  assert.equal(existsSync(resolve(root, "workspace/hello.txt")), false);
  const transcript = events("run-deny");
  assert.equal(transcript.find((item) => item.event === "tool_request")?.tool, "run_command");
  assert.equal(transcript.find((item) => item.event === "approval")?.result, "deny");
  assert.equal(transcript.some((item) => item.event === "observation"), false);
  assert.equal(transcript.at(-1).event, "failure");
});

test("run_command rejects cwd that escapes workspace", async () => {
  const tools = new ToolRegistry(resolve(root, "workspace"));
  await assert.rejects(
    () =>
      tools.call({
        kind: "tool",
        tool: "run_command",
        arguments: { argv: [process.execPath, "-e", "1"], cwd: ".." }
      }),
    /cwd escapes workspace/
  );
});

test("run_command rejects non-argv forms", async () => {
  const tools = new ToolRegistry(resolve(root, "workspace"));
  await assert.rejects(
    () =>
      tools.call({
        kind: "tool",
        tool: "run_command",
        arguments: { argv: "echo hi" as unknown as string[] }
      }),
    /non-empty argv array/
  );
  await assert.rejects(
    () =>
      tools.call({
        kind: "tool",
        tool: "run_command",
        arguments: { argv: [] }
      }),
    /non-empty argv array/
  );
  await assert.rejects(
    () =>
      tools.call({
        kind: "tool",
        tool: "run_command",
        arguments: { argv: [process.execPath, 1 as unknown as string] }
      }),
    /argv elements must be strings/
  );
});

test("InteractiveGate allow via injected reader then tool runs", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hfs-allow-"));
  const transcript = join(dir, "interactive-allow.jsonl");
  try {
    const answer = await runAgent({
      task: "Create hello.txt containing exactly ok",
      model: new FakeModel("ok"),
      gate: new InteractiveGate(scriptedAsk(["y"])),
      tools: new ToolRegistry(dir),
      transcript,
      workspace: dir
    });
    assert.match(answer, /hello\.txt/);
    assert.deepEqual(readFileSync(join(dir, "hello.txt")), Buffer.from("ok"));
    const lines = readFileSync(transcript, "utf8").trim().split("\n").map(JSON.parse);
    assert.equal(lines.find((item) => item.event === "approval")?.result, "allow");
    assert.equal(lines.some((item) => item.event === "observation"), true);
    assert.equal(lines.at(-1).event, "stop");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("InteractiveGate deny via injected reader never runs the tool", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hfs-deny-"));
  const transcript = join(dir, "interactive-deny.jsonl");
  try {
    await assert.rejects(
      () =>
        runAgent({
          task: "Create hello.txt containing exactly ok",
          model: new FakeModel("ok"),
          gate: new InteractiveGate(scriptedAsk(["n"])),
          tools: new ToolRegistry(dir),
          transcript,
          workspace: dir
        }),
      /approval deny/
    );
    assert.equal(existsSync(join(dir, "hello.txt")), false);
    const lines = readFileSync(transcript, "utf8").trim().split("\n").map(JSON.parse);
    assert.equal(lines.find((item) => item.event === "approval")?.result, "deny");
    assert.equal(lines.some((item) => item.event === "observation"), false);
    assert.equal(lines.at(-1).event, "failure");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("human-allow CLI with piped y records transcripts/human-allow.jsonl (not a TTY)", () => {
  const result = run("human-allow", "y\n");
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.deepEqual(readFileSync(resolve(root, "workspace/hello.txt")), Buffer.from("ok"));
  const transcript = events("human-allow");
  assert.equal(transcript.find((item) => item.event === "approval")?.result, "allow");
  assert.equal(transcript.find((item) => item.event === "proof")?.exactBytes, true);
  assert.equal(transcript.at(-1).event, "stop");
});

const interruptedFixture = resolve(root, "test/fixtures/interrupted-after-observation.jsonl");

async function seedInterrupted(dir: string, transcriptPath: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  const raw = await readFile(interruptedFixture, "utf8");
  await writeFile(transcriptPath, raw.replaceAll("WORKSPACE", dir), "utf8");
  await writeFile(join(dir, "hello.txt"), Buffer.from("ok"));
}

test("resume from interrupted fixture continues to stop without re-running write", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hfs-resume-"));
  const transcript = join(dir, "interrupted.jsonl");
  try {
    await seedInterrupted(dir, transcript);
    const before = readFileSync(transcript, "utf8").trim().split("\n").map(JSON.parse);
    assert.equal(before.at(-1).event, "observation");
    assert.equal(before.some((item: { event: string }) => item.event === "resume"), false);

    const answer = await runAgent({
      task: "ignored-on-resume",
      model: new FakeModel("ok"),
      gate: new FixedGate("allow"),
      tools: new ToolRegistry(dir),
      transcript,
      workspace: dir,
      resume: true
    });
    assert.match(answer, /hello\.txt/);
    assert.deepEqual(readFileSync(join(dir, "hello.txt")), Buffer.from("ok"));

    const lines = readFileSync(transcript, "utf8").trim().split("\n").map(JSON.parse);
    const resumeIdx = lines.findIndex((item: { event: string }) => item.event === "resume");
    assert.ok(resumeIdx >= 0, "expected resume event");
    assert.equal(lines.at(-1).event, "stop");
    assert.equal(lines.find((item: { event: string }) => item.event === "proof")?.exactBytes, true);

    // After resume: model should stop — no second tool_request / write.
    const afterResume = lines.slice(resumeIdx + 1);
    assert.equal(
      afterResume.some((item: { event: string }) => item.event === "tool_request"),
      false,
      "resume must not re-run an already-observed write"
    );
    assert.equal(afterResume.find((item: { event: string }) => item.event === "model_decision")?.decision?.kind, "stop");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("resume of terminal stop or failure is honest refuse", async () => {
  for (const terminal of ["stop", "failure"] as const) {
    const dir = await mkdtemp(join(tmpdir(), `hfs-resume-${terminal}-`));
    const transcript = join(dir, "terminal.jsonl");
    try {
      await mkdir(dir, { recursive: true });
      const body =
        terminal === "stop"
          ? [
              JSON.stringify({ event: "user", task: "Create hello.txt containing exactly ok" }),
              JSON.stringify({ event: "observation", step: 1, content: "{\"ok\":true}" }),
              JSON.stringify({ event: "stop", step: 2, answer: "done" })
            ].join("\n") + "\n"
          : [
              JSON.stringify({ event: "user", task: "Create hello.txt containing exactly ok" }),
              JSON.stringify({ event: "failure", error: "approval deny" })
            ].join("\n") + "\n";
      await writeFile(transcript, body, "utf8");

      await assert.rejects(
        () =>
          runAgent({
            task: "ignored",
            model: new FakeModel("ok"),
            gate: new FixedGate("allow"),
            tools: new ToolRegistry(dir),
            transcript,
            workspace: dir,
            resume: true
          }),
        /resume refused: transcript already terminal/
      );
      const lines = readFileSync(transcript, "utf8").trim().split("\n").map(JSON.parse);
      // Honest no-op: do not append resume or failure over a finished transcript.
      assert.equal(lines.some((item: { event: string }) => item.event === "resume"), false);
      assert.equal(lines.at(-1).event, terminal);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

test("reconstructForResume refuses incomplete step after observation", () => {
  const events = [
    { event: "user", task: "Create hello.txt containing exactly ok" },
    { event: "observation", step: 1, content: "{\"ok\":true}" },
    {
      event: "model_decision",
      step: 2,
      decision: { kind: "tool", tool: "write_file", arguments: { path: "hello.txt", content: "ok" } }
    },
    { event: "tool_request", step: 2, tool: "write_file", path: "/tmp/x", content: "ok" },
    { event: "approval", step: 2, result: "allow" }
  ];
  assert.throws(() => reconstructForResume(events), /continue only after a successful observation/);
});

test("resume CLI scenario continues from interrupted fixture", () => {
  const result = run("resume");
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.deepEqual(readFileSync(resolve(root, "workspace/hello.txt")), Buffer.from("ok"));
  const transcript = events("resume");
  assert.ok(transcript.some((item) => item.event === "resume"));
  assert.equal(transcript.at(-1).event, "stop");
  assert.equal(transcript.find((item) => item.event === "proof")?.exactBytes, true);
  const resumeIdx = transcript.findIndex((item) => item.event === "resume");
  assert.equal(
    transcript.slice(resumeIdx + 1).some((item) => item.event === "tool_request"),
    false
  );
});


test("memory kinds stay distinct under the same key", () => {
  const store = new MemoryStore();
  store.remember("working", "k", "w");
  store.remember("episode", "k", "e");
  store.remember("durable", "k", "d");
  assert.equal(store.recall("working", "k")?.value, "w");
  assert.equal(store.recall("episode", "k")?.value, "e");
  assert.equal(store.recall("durable", "k")?.value, "d");
  assert.equal(store.list("working").length, 1);
  assert.equal(store.list("episode").length, 1);
  assert.equal(store.list("durable").length, 1);
});

test("memory: write episode in step 1, later step reads it; journal memory events", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hfs-memory-"));
  const transcript = join(dir, "memory.jsonl");
  try {
    const memory = new MemoryStore({ durablePath: join(dir, "durable.json") });
    const answer = await runAgent({
      task: "Remember the proof bytes in episode memory, then create hello.txt containing exactly ok",
      model: new FakeModel("memory", memory),
      gate: new FixedGate("allow"),
      tools: new ToolRegistry(dir),
      transcript,
      workspace: dir,
      memory
    });
    assert.match(answer, /episode memory/);
    assert.deepEqual(readFileSync(join(dir, "hello.txt")), Buffer.from("ok"));

    const lines = readFileSync(transcript, "utf8").trim().split("\n").map(JSON.parse);
    const memoryEvents = lines.filter((item: { event: string }) => item.event === "memory");
    assert.ok(memoryEvents.some((item: { op: string; kind: string }) => item.op === "remember" && item.kind === "episode"));
    assert.ok(
      memoryEvents.some(
        (item: { op: string; kind: string; step?: number }) =>
          item.op === "recall" && item.kind === "episode" && item.step === 2
      ),
      "step 2 must recall episode across steps"
    );
    assert.equal(lines.at(-1).event, "stop");
    assert.equal(lines.find((item: { event: string }) => item.event === "proof")?.exactBytes, true);

    // Same key across kinds stayed distinct in the store after the run.
    assert.equal(memory.recall("episode", "proof-bytes")?.value, "ok");
    assert.equal(memory.recall("durable", "proof-bytes")?.value, "durable-not-used-for-write");
    assert.notEqual(memory.recall("episode", "proof-bytes")?.value, memory.recall("durable", "proof-bytes")?.value);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("durable memory survives a new MemoryStore instance", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hfs-durable-"));
  const durablePath = join(dir, "durable.json");
  try {
    const first = new MemoryStore({ durablePath });
    first.loadDurable();
    first.remember("durable", "pref", "ok");
    first.remember("working", "scratch", "gone");
    first.remember("episode", "note", "gone");

    const second = new MemoryStore({ durablePath });
    second.loadDurable();
    assert.equal(second.recall("durable", "pref")?.value, "ok");
    assert.equal(second.recall("working", "scratch"), undefined);
    assert.equal(second.recall("episode", "note"), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("fresh runAgent clears working and episode but keeps durable", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hfs-mem-wipe-"));
  const transcript = join(dir, "wipe.jsonl");
  const durablePath = join(dir, "durable.json");
  try {
    const memory = new MemoryStore({ durablePath });
    memory.loadDurable();
    memory.remember("durable", "pref", "keep-me");
    memory.remember("episode", "old", "wipe-me");
    memory.remember("working", "old", "wipe-me");

    // FakeModel ok ignores memory; run still clears run-scoped kinds.
    await runAgent({
      task: "Create hello.txt containing exactly ok",
      model: new FakeModel("ok"),
      gate: new FixedGate("allow"),
      tools: new ToolRegistry(dir),
      transcript,
      workspace: dir,
      memory
    });
    assert.equal(memory.recall("durable", "pref")?.value, "keep-me");
    assert.equal(memory.recall("episode", "old"), undefined);
    assert.equal(memory.recall("working", "old"), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("memory CLI scenario records transcripts/memory.jsonl", () => {
  const result = run("memory");
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.deepEqual(readFileSync(resolve(root, "workspace/hello.txt")), Buffer.from("ok"));
  const transcript = events("memory");
  assert.ok(transcript.some((item) => item.event === "memory" && item.op === "remember" && item.kind === "episode"));
  assert.ok(transcript.some((item) => item.event === "memory" && item.op === "recall" && item.kind === "episode"));
  assert.equal(transcript.find((item) => item.event === "proof")?.exactBytes, true);
  assert.equal(transcript.at(-1).event, "stop");
});


test("projector turns a known event sequence into expected lines", () => {
  const sequence = [
    { event: "user", task: "Create hello.txt containing exactly ok" },
    {
      event: "model_decision",
      step: 1,
      decision: { kind: "tool", tool: "write_file", arguments: { path: "hello.txt", content: "ok" } }
    },
    {
      event: "tool_request",
      step: 1,
      tool: "write_file",
      path: "/tmp/ws/hello.txt",
      content: "ok"
    },
    { event: "approval", step: 1, result: "allow" },
    { event: "observation", step: 1, content: "{\"ok\":true}" },
    { event: "memory", step: 1, op: "remember", kind: "episode", key: "proof-bytes", value: "ok" },
    {
      event: "model_decision",
      step: 2,
      decision: { kind: "stop", answer: "hello.txt contains exactly ok" }
    },
    {
      event: "proof",
      path: "/tmp/ws/hello.txt",
      expectedHex: "6f6b",
      actualHex: "6f6b",
      exactBytes: true
    },
    { event: "stop", step: 2, answer: "hello.txt contains exactly ok" }
  ];

  const lines = sequence.flatMap((event) => projectEvent(event, false));
  const joined = lines.join("\n");
  assert.match(joined, /\[task\].*Create hello\.txt containing exactly ok/);
  assert.match(joined, /\[model\] step=1 tool → write_file/);
  assert.match(joined, /\[tool\?\] step=1 write_file path=\/tmp\/ws\/hello\.txt/);
  assert.match(joined, /\[gate\] step=1 allow/);
  assert.match(joined, /\[obs\] step=1/);
  assert.match(joined, /\[memory\] step=1 remember episode\/proof-bytes/);
  assert.match(joined, /\[proof\] exactBytes=true/);
  assert.match(joined, /\[stop\] step=2 hello\.txt contains exactly ok/);
  assert.match(joined, /=== done ===/);
  // No ANSI when useAnsi=false
  assert.equal(joined.includes("\u001b["), false);

  const captured: string[] = [];
  const projector = new EventProjector({ write: (line) => captured.push(line), useAnsi: false });
  projector.projectAll(sequence);
  assert.deepEqual(captured, lines);
});

test("tui CLI scenario projects events and writes transcripts/tui.jsonl", () => {
  const result = run("tui");
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.deepEqual(readFileSync(resolve(root, "workspace/hello.txt")), Buffer.from("ok"));
  const transcript = events("tui");
  assert.equal(transcript.at(-1).event, "stop");
  assert.equal(transcript.find((item) => item.event === "proof")?.exactBytes, true);
  assert.equal(transcript.find((item) => item.event === "approval")?.result, "allow");
  // Projector output on stdout (sections / tags)
  assert.match(result.stdout, /\[task\]/);
  assert.match(result.stdout, /\[gate\].*allow/);
  assert.match(result.stdout, /\[proof\]/);
  assert.match(result.stdout, /\[stop\]/);
  assert.match(result.stdout, /transcript=.*tui\.jsonl/);
});

test("runAgent onEvent receives the same objects journaled to JSONL", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hfs-tui-"));
  const transcript = join(dir, "live-tui.jsonl");
  try {
    const seen: object[] = [];
    const answer = await runAgent({
      task: "Create hello.txt containing exactly ok",
      model: new FakeModel("ok"),
      gate: new FixedGate("allow"),
      tools: new ToolRegistry(dir),
      transcript,
      workspace: dir,
      onEvent: (event) => seen.push(event)
    });
    assert.match(answer, /hello\.txt/);
    const lines = readFileSync(transcript, "utf8").trim().split("\n").map(JSON.parse);
    assert.equal(seen.length, lines.length);
    assert.deepEqual(seen, lines);
    assert.equal(lines.at(-1).event, "stop");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
