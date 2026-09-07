# Build a tiny coding-agent harness from scratch

Part 1. Tonight's cut is a keyless Node 22 loop that can write two bytes, only after Allow, and then refuse to treat the model's sentence as success. The proof lives on disk. If the file is missing, the bytes are wrong, the gate says no, the model throws, or the model never stops, the process exits nonzero. That is the whole lesson. Not a product clone, not a provider client, not DeepHarness.

## What we built tonight

The demo is one task:

> Create `hello.txt` containing exactly `ok`.

I re-ran the frozen tree at `/workspace/harness-from-scratch` on Node v22.23.2. Two tests pass. `workspace/hello.txt` is the two bytes `6f6b`. `transcripts/allow.jsonl` records this sequence and nothing fancier: user, then `model_decision` `write_file`, then `tool_request` with an absolute path, then approval `allow`, then observation, then model `stop`, then proof `exactBytes: true`, then `stop`. Deny, timeout, model-error, missing-proof, and non-stop all exit nonzero with a final journal event `failure`.

The command that produced that is not a blog snippet. It is the script in the repo:

```sh
cd /workspace/harness-from-scratch
./run-proof.sh
```

That is the claim for Part 1. A stack, a bounded loop, and this-run evidence. Everything else is a later lesson, or it is not proven.

## Architecture

Nine TypeScript modules under src/ plus the test (FakeModel freeze plus live guest). Zero third-party libraries.

The model is a guest. It returns a Decision. It does not touch the filesystem.

```mermaid
flowchart LR
  User["User task"] --> CLI["cli.ts"]
  CLI --> Loop["runAgent loop"]
  Loop --> Model["FakeModel"]
  Loop --> Gate["FixedGate"]
  Loop --> Tools["write_file registry"]
  Loop --> Verifier["exact-byte hello.txt"]
  Loop --> Journal["transcripts jsonl"]
```

File roles, as they actually sit on disk:

| File | Job in this freeze |
|---|---|
| `src/contracts.ts` | Model, ApprovalGate, Decision, GateResult |
| `src/model.ts` | FakeModel (ok / error / loop) |
| `src/openaiCompatible.ts` | OpenAICompatibleClient + clientFromEnv (optional live guest) |
| `src/gate.ts` | FixedGate returns a pre-set allow / deny / timeout |
| `src/tools.ts` | ToolRegistry with one spec: write_file |
| `src/harness.ts` | Bounded loop, JSONL append, verifier that owns done |
| `src/cli.ts` | Scenario wiring and exit codes |
| `test/harness.test.ts` | Two tests: Allow proof, and the five failures |
| `run-proof.sh` | Node 22 pin, tests, Allow run, independent byte check |

The model is a guest. It returns a Decision. It does not append the journal. It does not decide that the run succeeded.

## Stack decision, and why

I wanted the smallest runtime that still feels like shipping code, not a notebook. package.json is the whole install: no dependencies, no compiler. Node 22 runs erasable TypeScript with --experimental-strip-types. Types are deleted at load. node:test, node:fs/promises, node:path, and node:child_process cover the proof.

That flag is the first real friction. The box system Node is v20.19.2. Strip-types is a Node 22 feature. ./run-proof.sh does not hope PATH is right. It pins /workspace/bin/node-v22.23.2-linux-x64/bin/node. If you copy the package.json scripts onto a v20 machine, they will not start.

Bun can wait until startup or install cost is the measured problem. Rust can wait until isolation is the bottleneck. Python stays useful for later evals. For a loop that writes two bytes and journals eight JSON lines, Node 22 was enough. I did not clone DeepHarness. I did not vendor grok-kit. Lessons from those trees show up later as rules, not as imported modules.

`package.json` is the whole install:

```json
{
  "name": "harness-from-scratch",
  "private": true,
  "type": "module",
  "scripts": {
    "demo": "node --experimental-strip-types src/cli.ts allow",
    "test": "node --experimental-strip-types --test test/harness.test.ts"
  },
  "engines": { "node": ">=22" }
}
```

`run-proof.sh` pins the binary:

```sh
NODE=/workspace/bin/node-v22.23.2-linux-x64/bin/node
"$NODE" --version
"$NODE" --experimental-strip-types --test test/harness.test.ts
"$NODE" --experimental-strip-types src/cli.ts allow
```

## The loop as a state machine

runAgent is a for loop with maxSteps defaulting to 3. Mentally it is this machine.

```mermaid
stateDiagram-v2
[*] --> MODEL
MODEL --> CONSENT: kind tool write_file
MODEL --> VERIFY: kind stop
MODEL --> FAIL: decide throws
CONSENT --> TOOL: gate allow
CONSENT --> FAIL: deny or timeout
TOOL --> MODEL: observation pushed
MODEL --> FAIL: maxSteps with no stop
VERIFY --> DONE: hello.txt bytes equal ok
VERIFY --> FAIL: missing file or wrong bytes
DONE --> [*]
FAIL --> [*]
```

Walk it in the order the code actually takes.

**MODEL.** Call model.decide(messages, tools.specs). Journal model_decision. If that throws, the catch journals failure and rethrows.

**CONSENT.** A tool decision does not execute. The loop first journals tool_request with an absolute path, then gate.check(decision). Journal approval. Anything other than allow throws. Mutation has not happened yet.

**TOOL.** Only then tools.call(decision). The observation is JSON. It is pushed as a tool message and journaled. Next step is MODEL again.

**VERIFY.** A stop decision does not return. The loop reads hello.txt itself. Missing file throws. Bytes that are not exactly ok throw. Only then it journals proof with exactBytes true, journals stop, and returns the model answer.

**DONE or FAIL.** Done is a stop event at the end of the JSONL and a zero exit. Fail is a failure event and a nonzero exit. The model prose is never the pass bit. Default bound is three steps. The happy path uses two: write, then stop. The non-stop scenario burns all three on write_file and dies on model did not stop before maxSteps.

## Code walkthrough

### Contracts: the model is one method

src/contracts.ts is 19 lines. The loop only needs two decision shapes, a message list, a model, a tool spec, and a gate. A later HTTP client implements Model. A later interactive prompt implements ApprovalGate. The loop should not care. Tonight neither of those exists.

```ts
export type WriteDecision = {
  kind: "tool";
  tool: "write_file";
  arguments: { path: string; content: string };
};

export type StopDecision = { kind: "stop"; answer: string };
export type Decision = WriteDecision | StopDecision;
export type Message = { role: "user" | "tool"; content: string };

export interface Model {
  decide(messages: Message[], tools: ToolSpec[]): Promise<Decision>;
}

export type ToolSpec = { name: string; description: string };
export type GateResult = "allow" | "deny" | "timeout";
export interface ApprovalGate {
  check(decision: WriteDecision): Promise<GateResult>;
}
```

### FakeModel: a fixture, not a provider

src/model.ts is the first Model. No network. No key. It does not read _tools. The three modes are the three ways a model can behave in this freeze: cooperate, throw, or never stop.
Mode ok: first call has no tool message, so it asks for write_file. Second call sees the observation and stops. Mode error: throw before any tool. Mode loop: ignore observations and keep asking for the same write, so maxSteps can catch it. The path and content are hardcoded. That is honest for v0. The loop is real. The model is a scripted actor.

```ts
export class FakeModel implements Model {
  private readonly mode: "ok" | "error" | "loop";
  constructor(mode: "ok" | "error" | "loop" = "ok") { this.mode = mode; }

  async decide(messages: Message[], _tools: ToolSpec[]): Promise<Decision> {
    if (this.mode === "error") throw new Error("deterministic model failure");
    if (this.mode === "loop" || !messages.some((message) => message.role === "tool")) {
      return { kind: "tool", tool: "write_file", arguments: { path: "hello.txt", content: "ok" } };
    }
    return { kind: "stop", answer: "hello.txt contains exactly ok" };
  }
}
```

### FixedGate: Allow is a value, not a UI

check ignores the decision. There is no TTY, no once/always, no timeout clock. timeout is a stored GateResult, the same kind of fixture as deny. The loop still treats both as not-allow. Do not read this class as an interactive Allow prompt. It is a scenario knob.

```ts
export class FixedGate implements ApprovalGate {
  private readonly result: GateResult;
  constructor(result: GateResult) { this.result = result; }
  async check(_decision: WriteDecision): Promise<GateResult> { return this.result; }
}
```

### One registered write, confined by strings

src/tools.ts advertises a single spec. There is no free-form shell. There is no rm. There is no second tool the model can invent. Execution resolves the workspace root and the target, then refuses anything that is not the root and does not stay under root plus sep.
Two details matter more than they look. First: this is path confinement, not an OS sandbox. A string prefix on resolved paths. No seccomp, no container, no separate UID. Second: actuallyWrite can be false. The observation still returns the path and the content as JSON. The missing-proof scenario uses that on purpose. The model sees a successful-looking tool result. The verifier then reads the disk and fails. Observation is not proof.

```ts
export class ToolRegistry {
  readonly specs: ToolSpec[] = [{ name: "write_file", description: "Write exact UTF-8 content inside the workspace" }];
```

```ts
  async call(decision: WriteDecision): Promise<string> {
    const root = resolve(this.workspace);
    const target = resolve(root, decision.arguments.path);
    if (target !== root && !target.startsWith(root + sep)) throw new Error("path escapes workspace");
    if (this.actuallyWrite) {
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, Buffer.from(decision.arguments.content, "utf8"));
    }
    return JSON.stringify({ path: target, content: decision.arguments.content });
  }
```

### The loop: consent before call, bytes before stop

src/harness.ts starts a run by deleting the transcript. Each run JSONL is this run, not a resume log. event is append-only JSONL. One object, one newline, parent dirs created as needed. On stop, the verifier is not a helper the model can skip. It is the only path to a return.
On a tool decision, the request is journaled before the gate, with the path already resolved to absolute form. Then the gate. Then, only if allow, the call. If the loop falls out of maxSteps without a stop, that is a failure too. Every throw, including gate and proof, lands in the catch which journals failure and rethrows. The journal always ends. Success ends on stop. Everything else ends on failure.

Transcript wipe and user event:

```ts
export async function runAgent(options: RunOptions): Promise<string> {
  await rm(options.transcript, { force: true });
  const messages: Message[] = [{ role: "user", content: options.task }];
  await event(options.transcript, { event: "user", task: options.task });
```

Verifier on stop:

```ts
      if (decision.kind === "stop") {
        const proofPath = resolve(options.workspace, "hello.txt");
        let bytes: Buffer;
        try {
          bytes = await readFile(proofPath);
        } catch {
          throw new Error("missing proof: hello.txt was not created");
        }
        if (!bytes.equals(Buffer.from("ok"))) throw new Error("missing proof: hello.txt bytes are not exactly 'ok'");
        await event(options.transcript, {
          event: "proof",
          path: proofPath,
          expectedHex: "6f6b",
          actualHex: bytes.toString("hex"),
          exactBytes: true
        });
        await event(options.transcript, { event: "stop", step, answer: decision.answer });
        return decision.answer;
```

Consent before mutation:

```ts
      await event(options.transcript, {
        event: "tool_request",
        step,
        tool: decision.tool,
        path: resolve(options.workspace, decision.arguments.path),
        content: decision.arguments.content
      });
      const gate = await options.gate.check(decision);
      await event(options.transcript, { event: "approval", step, result: gate });
      if (gate !== "allow") throw new Error(`approval ${gate}`);
      const observation = await options.tools.call(decision);
      messages.push({ role: "tool", content: observation });
      await event(options.transcript, { event: "observation", step, content: observation });
```

Failure journal:

```ts
    throw new Error("model did not stop before maxSteps");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await event(options.transcript, { event: "failure", error: message });
    throw error;
```

### CLI: six scenarios, one binary

src/cli.ts maps argv to fixtures. Default is allow. It always deletes workspace/hello.txt first so a previous Allow cannot leak into missing-proof. Catch sets process.exitCode = 1 and prints the transcript path. The tests spawn this same CLI. They do not reimplement the loop.

```ts
const scenario = process.argv[2] ?? "allow";
const root = resolve(import.meta.dirname, "..");
const workspace = resolve(root, "workspace");
const transcript = resolve(root, `transcripts/${scenario}.jsonl`);
await rm(resolve(workspace, "hello.txt"), { force: true });

const gate: GateResult = scenario === "deny" ? "deny" : scenario === "timeout" ? "timeout" : "allow";
const modelMode = scenario === "model-error" ? "error" : scenario === "non-stop" ? "loop" : "ok";
const model = new FakeModel(modelMode);
const tools = new ToolRegistry(workspace, scenario !== "missing-proof");
```

### Tests and a third reader of the bytes

test/harness.test.ts is two tests. The first runs allow, asserts exit 0, asserts workspace/hello.txt equals Buffer.from("ok"), and asserts the JSONL ends on stop with approval allow and proof.exactBytes true. The second loops deny, timeout, model-error, missing-proof, non-stop: each must be nonzero, each transcript must end on failure. run-proof.sh then runs Allow again and reads the file and the transcript a third time, outside the harness process. Three readers of the same two bytes: the loop verifier, the test, and the proof script. That is this-run evidence. It is not a benchmark.

Independent verify from run-proof.sh:

```sh
"$NODE" --experimental-strip-types - <<'NODE'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const transcript = readFileSync("transcripts/allow.jsonl", "utf8").trim().split("\n").map(JSON.parse);
assert.deepEqual(readFileSync("workspace/hello.txt"), Buffer.from("ok"));
assert.equal(transcript.at(-1).event, "stop");
assert.equal(transcript.find((event) => event.event === "proof")?.exactBytes, true);
console.log("independent verify: path=workspace/hello.txt bytes=6f6b final=stop");
NODE
```

## The Allow transcript, line by line

This is `transcripts/allow.jsonl` after the re-run. Eight lines. I am quoting them as they sit on disk, not as I wish they looked.

**Line 1.** The task enters the journal before any model call.

```json
{"event":"user","task":"Create hello.txt containing exactly ok"}
```

**Line 2.** Step 1, MODEL. FakeModel has no tool message yet, so it requests the only registered write, with the hardcoded relative path and content.

```json
{"event":"model_decision","step":1,"decision":{"kind":"tool","tool":"write_file","arguments":{"path":"hello.txt","content":"ok"}}}
```

**Line 3.** CONSENT starts by recording what would be mutated. The path is already absolute. The content is exact. This line is on disk even in deny and timeout runs. The request is evidence. The write is not.

```json
{"event":"tool_request","step":1,"tool":"write_file","path":"/workspace/harness-from-scratch/workspace/hello.txt","content":"ok"}
```

**Line 4.** FixedGate was constructed with allow. Mutation is still in the future.

```json
{"event":"approval","step":1,"result":"allow"}
```

**Line 5.** TOOL ran. Observation is a JSON string of the resolved path and the content. This is what the model will see on the next decide. It is not the verifier.

```json
{"event":"observation","step":1,"content":"{\"path\":\"/workspace/harness-from-scratch/workspace/hello.txt\",\"content\":\"ok\"}"}
```

**Line 6.** Step 2, MODEL again. A tool message exists, mode is ok, so FakeModel returns stop. The answer is a sentence. The loop does not return yet.

```json
{"event":"model_decision","step":2,"decision":{"kind":"stop","answer":"hello.txt contains exactly ok"}}
```

**Line 7.** VERIFY. The harness read the file. Expected hex 6f6b is ok. Actual hex 6f6b. exactBytes is true. If this line is missing, the run is not done, no matter what line 6 said.

```json
{"event":"proof","path":"/workspace/harness-from-scratch/workspace/hello.txt","expectedHex":"6f6b","actualHex":"6f6b","exactBytes":true}
```

**Line 8.** DONE. Final event is stop, not failure. Exit 0. The sentence is allowed to exist because the bytes already matched.

```json
{"event":"stop","step":2,"answer":"hello.txt contains exactly ok"}
```

That sequence is the artifact. The lesson points at it. It does not replace it.

## Failure table

Same binary. Same task string. Different fixtures. Each of these must exit nonzero, and each transcript must end on failure.

| Scenario | CLI wiring | Last journal event | What actually failed |
|---|---|---|---|
| deny | FixedGate("deny"), FakeModel ok, write enabled | failure: approval deny | CONSENT. tool_request is journaled. tools.call never runs. File is not created. |
| timeout | FixedGate("timeout") | failure: approval timeout | Same consent fail. timeout is a GateResult, not a wall-clock race. No write. |
| model-error | FakeModel("error") | failure: deterministic model failure | MODEL throws on the first decide. No model_decision line. No tool. No gate. |
| missing-proof | ToolRegistry(workspace, false) | failure: missing proof: hello.txt was not created | TOOL succeeds as JSON. MODEL stops. VERIFY reads disk, file is absent. Observation lied. |
| non-stop | FakeModel("loop"), default maxSteps 3 | failure: model did not stop before maxSteps | Three write/allow/observe cycles. No kind stop. Bound hit. |
Deny and timeout share a shape on purpose. The loop has one not-allow path: if gate is not allow, throw. The journal keeps the specific result, so you can tell them apart afterwards. Missing-proof is the most important failure in the table. The model did the right thing: it wrote (it thinks), then it stopped, then it said the file contains ok. The run still fails. **Done is not model prose.** Non-stop is the bound. A cooperative FakeModel is not a proof that a real model will ever return stop. Three steps and out, with every attempt still going through Allow.

Recorded last events from the frozen transcripts:

`transcripts/deny.jsonl` ends:

```json
{"event":"failure","error":"approval deny"}
```

`transcripts/timeout.jsonl` ends:

```json
{"event":"failure","error":"approval timeout"}
```

`transcripts/model-error.jsonl` ends:

```json
{"event":"failure","error":"deterministic model failure"}
```

`transcripts/missing-proof.jsonl` ends:

```json
{"event":"failure","error":"missing proof: hello.txt was not created"}
```

`transcripts/non-stop.jsonl` ends:

```json
{"event":"failure","error":"model did not stop before maxSteps"}
```

## Lessons borrowed from DeepHarness and grok-kit

I learned these as rules, then built a folder that is not those repos. Nothing in this tree is RuntimeKernel. Nothing claims DeepHarness shipped. grok-kit stays a skill kit on a host. This lesson steals four laws and implements them at two-byte scale.
**Allow before mutation.** A coding agent that writes first and asks later is a script with extra steps. DeepHarness treats approval as a control-plane event, not a log line after the fact. grok-kit host story still ends on a human click for the things that matter. In this freeze the gate is FixedGate, which is not a click. The order is the steal: tool_request, then approval, then tools.call. Deny and timeout prove the write did not happen.

**Done is not model prose.** DeepHarness delivery gate and verifier exist because the model said completed is how stub PRs merge. grok-kit proof voice is the same idea in a smaller kit: do not invent the pass. Here, StopDecision.answer is stored, then ignored as a success signal. readFile plus bytes.equals(Buffer.from("ok")) owns done. The missing-proof transcript is the teaching artifact for this law.

**This-run evidence.** A session log that can be overwritten by a later process is a diary, not a proof. DeepHarness journals task state as JSONL. grok-kit keeps winner rows that have to be grounded. This harness deletes the transcript at the start of runAgent, then appends one event per line for this invocation. run-proof.sh reads that file after the process exits. The Allow sequence above is the evidence. A README sentence is not.

**Tools are registered, not free-form.** A model that can emit any shell string is not using a harness. It is using your user. DeepHarness and grok-kit both treat tools as a registry the loop advertises. This freeze advertises one ToolSpec named write_file. FakeModel still hardcodes that name, which is a v0 cheat, but the executor will not run a tool that is not on the registry. There is no bash tool in Part 1. That is a refusal, not a missing feature report.

## Mistakes and sharp edges from the build

These are not hypothetical. They showed up while making the freeze pass.

**FixedGate is not interactive Allow.** check returns the constructor argument and ignores the decision. You cannot sit at this CLI and type deny. The deny transcript is real, the UI is not. If a later lesson says Allow, it has to leave a live keystroke on disk.

**FakeModel is not a provider.** No HTTP, no streaming, no tool-choice parsing, no retries. It ignores ToolSpec[]. It ignores the task string. Swap it for a real client tomorrow and you will discover that decide is an interface, not a protocol.

**Path confinement is not an OS sandbox.** resolve plus startsWith(root + sep) keeps hello.txt under workspace/. It does not stop a future bash tool. It does not contain network. It does not contain writes the Node process can make some other way.

**System Node was the wrong Node.** v20.19.2 is on PATH. experimental-strip-types is not a v20 flag. The first honest run used the pinned v22.23.2 binary in run-proof.sh.

**The proof is hardcoded to hello.txt / ok.** The verifier does not parse the task. It does not take an expected-bytes argument. expectedHex is the literal 6f6b. A general harness would fail this review on purpose. v0 is allowed to be specific. It is not allowed to pretend it is general.

**Timeout is an enum.** There is no AbortController, no requestTimeoutMs, no hung decide. The timeout failure is FixedGate("timeout"). Useful as a consent branch. Misleading if you read it as a deadline test.

**The missing-proof observation is a lie the model cannot see. actuallyWrite false still returns JSON of path and content. Tonight we wanted the verifier to be the adult in the room. A later registry should return an error observation when it did not write. The transcript is wiped per run: no resume, no crash recovery. maxSteps is not a budget. Three iterations. No tokens, no cost, no compaction.

## Exact commands to reproduce

From this machine, with the pinned Node 22:
```sh
cd /workspace/harness-from-scratch
./run-proof.sh
```
That prints the Node version, runs test/harness.test.ts (two tests: Allow proof, and the five failures), runs src/cli.ts allow, then independently asserts workspace/hello.txt is Buffer.from("ok") and that transcripts/allow.jsonl ends on stop with proof.exactBytes true.
If Node 22 is already on PATH, the same cuts are:

```sh
node --experimental-strip-types --test test/harness.test.ts
node --experimental-strip-types src/cli.ts allow
```

The failure scenarios, each expected nonzero:
```sh
node --experimental-strip-types src/cli.ts deny
node --experimental-strip-types src/cli.ts timeout
node --experimental-strip-types src/cli.ts model-error
node --experimental-strip-types src/cli.ts missing-proof
node --experimental-strip-types src/cli.ts non-stop
```

Inspect the artifacts after Allow. You want hello.txt hex 6f6b and a final JSONL line whose event is stop. Decision record for this freeze: docs/DECISIONS.md. This lesson: /workspace/article/harness-series/PART-1-LESSON.md. The older PART-1.md in the same folder is obsolete. Leave it.

## What Part 2 will add, and what we refuse to add yet

Part 2 stays in this folder. The next real gap is consent you can feel: a gate that is not a constructor argument. Live Allow and Deny, with the same JSONL shape (tool_request then approval then either observation or failure), and a recorded run where a human-shaped decision is the thing that changed. Until that exists on disk, Allow in this lesson means FixedGate.
What this freeze does not prove, and what we refuse to add just to look complete:

- No real model provider, no API key, no network decide.
- No prompt parsing, no tool-choice JSON from a vendor, no streaming.
- No interactive TUI. FixedGate is not a click.
- No OS sandbox. Path confinement is a string check.
- No shell tool, no read tool, no general registry beyond write_file.
- No retries, no failover, no concurrency, no resume, no token accounting.
- No port of DeepHarness RuntimeKernel. No grok-kit runtime claim. No multi-agent. No invented pass rate.

Two tests passed. Two bytes matched. Five failures exited nonzero. That is Part 1. The next lesson starts when the gate can say no without being told to say no in argv.

---

## Live guest (same Model interface)

After FakeModel proves the loop without a key, this freeze also ships src/openaiCompatible.ts. OpenAICompatibleClient implements the same Model.decide contract over HTTP. clientFromEnv accepts OPENAI_API_KEY or OPENROUTER_API_KEY (OpenRouter defaults when only that key is set). CLI scenario live and the proof script exercise the same Allow, write, exact-byte path and write transcripts/live-allow.jsonl.

Cautions that match the freeze:

- Set OPENAI_BASE_URL to the origin only. Do not put /v1 on that base; the client appends /v1/chat/completions.
- Live is a side demo when a key is present. Keep it out of CI. Keyless Fake tests stay mandatory.
- Today gate is still FixedGate: a pre-set allow, deny, or timeout in the constructor. Nobody typed yes in a terminal for these runs.

| File | Job |
| --- | --- |
| src/openaiCompatible.ts | OpenAICompatibleClient + clientFromEnv |
| src/cli.ts scenario live | Wires the HTTP guest; skips cleanly with no key |
| run-proof.sh | Fake always; live verify only when a key is set |

## How to use this article

1. Run the proof from the repo root.
2. Read files in the README guided-tour order.
3. Open transcripts/allow.jsonl and walk user, model_decision, tool_request, approval, observation, proof, stop.
4. Run one failure scenario (deny) and confirm the write never lands.
5. Keep publish held until Ashish cuts the X article; this in-repo copy is the tutorial source of truth for getting started.
