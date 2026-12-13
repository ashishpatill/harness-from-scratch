# Build a tiny coding-agent harness from scratch

A coding agent is two pieces glued together. The **model** proposes the next step. The **harness** is the small runtime around it: it asks Allow before any write, runs only what was allowed, and proves done by reading the disk itself.

This repo is that loop in Node 22 with zero third-party packages. Part 1 proves one task people can hold in their head:

> Create hello.txt containing exactly ok.

You get a FakeModel path that needs no API key, plus an optional live OpenAI-compatible guest on the same Allow, write, and byte-check path. The model never writes the disk and never decides that the run succeeded.

[The companion X article series (part 1):](https://x.com/BuiltinMind/status/2100341284900852197?a=k60VKOH1BK0bLyOeg3E&s=20).

---

## Prerequisites

- **Node.js >= 22** on your PATH (erasable TypeScript via `--experimental-strip-types`)
- A shell. No package install. No compiler.

Confirm node reports v22 or higher before you run the proof.

---

---

## Shared boundary: Model.decide

Fake and live are guests behind one method. The harness never cares which guest answered.

```ts
// src/contracts.ts
export interface Model {
  decide(messages: Message[], tools: ToolSpec[]): Promise<Decision>;
}
```

- FakeModel (src/model.ts) — no network, no key. Modes: ok, error, loop, run.
- OpenAICompatibleClient (src/openaiCompatible.ts) — same interface over HTTP via clientFromEnv.

## FakeModel first, then live guest

**1. Fake (required)**

```text
./run-proof.sh
# or package scripts: test, then demo
```

Opens: workspace/hello.txt (bytes ok / hex 6f6b), transcripts/allow.jsonl (ends stop, proof.exactBytes true).

**2. Live (optional, same Allow → write → byte proof)**

```text
# KEY: OPENAI_API_KEY or OPENROUTER_API_KEY
package script: live
# equivalent CLI scenario: live
```

Opens: transcripts/live-allow.jsonl. No key → clean skip exit 0.

## Allow → bytes proof (what the article should cite)

Order on a successful Allow run, owned by src/harness.ts:

1. model.decide returns write_file hello.txt / ok
2. journal tool_request (absolute path) then gate.check → allow (FixedGate or InteractiveGate)
3. ToolRegistry.call writes inside workspace
4. model stops; harness readFile hello.txt and checks bytes equal ok
5. journal proof (expectedHex 6f6b, exactBytes true) then stop

Deny / timeout never reach the write. Model prose never counts as done.

---

## 5-minute start

From this repo root, run the proof script named run-proof.sh (see also package scripts test and demo).

What success looks like:

1. Tests pass (Allow success + five failure scenarios).
2. workspace/hello.txt is exactly the two bytes ok (hex 6f6b).
3. transcripts/allow.jsonl ends on stop with proof.exactBytes true.

Optional live guest: set OPENAI_API_KEY or OPENROUTER_API_KEY, then run package script live. Without a key, live prints a skip and exits 0. Fake remains mandatory.

Set OPENAI_BASE_URL to the origin only. Do not put /v1 on that base; the client appends /v1/chat/completions.

---

## Guided tour (read order)

Walk the code in this order. Each file is short on purpose.

| Step | File | What you learn |
| --- | --- | --- |
| 1 | src/contracts.ts | Model, Decision, ApprovalGate, GateResult |
| 2 | src/model.ts | FakeModel, scripted guest, no network |
| 3 | src/gate.ts | FixedGate (tests) + InteractiveGate (human y/N, injectable AskFn) |
| 4 | src/tools.ts | write_file + argv-only run_command, cwd confined |
| 5 | src/harness.ts | decide, Allow, tool, or verify bytes then stop; optional JSONL resume; optional memory; optional onEvent |
| 6 | src/memory.ts | working / episode / durable — key lookup only, no RAG |
| 7 | src/tui.ts | Event projection TUI — journal events → stdout sections |
| 8 | src/cli.ts | allow deny timeout model-error missing-proof non-stop run-allow run-deny human-allow resume memory tui live |
| 9 | src/openaiCompatible.ts | Same Model interface over HTTP |
| 10 | test/harness.test.ts | What green means for Part 1 + memory + TUI locks |
| 11 | run-proof.sh | Fake always; live only if a key is present |

Deeper walkthrough:

- docs/articles/part-1.md — start here after the 5-minute run
- docs/DECISIONS.md — why each freeze choice exists
- docs/articles/README.md — article index

---

## The loop in one picture

```text
task
  then model.decide
      tool write_file or run_command?  journal request then gate.check (Fixed or Interactive)
            allow  then tools.call then observation then decide again
            deny / timeout then failure (no write / no spawn)
      stop?  harness reads hello.txt itself
            bytes equal ok then proof and stop
            missing / wrong then failure
```

Allow is a gate, not a vibe. Deny means the write or spawn never runs. Done is bytes you check, not a model sentence that says done.

---

## Demo: argv-only run_command

```text
node --experimental-strip-types src/cli.ts run-allow
# deny path (process must not run):
node --experimental-strip-types src/cli.ts run-deny
```

FakeModel mode `run` proposes `run_command` with argv `[node, -e, …]` that writes `hello.txt` / `ok` and a `ran.txt` marker. Allow journals observation and still proves done via exact bytes. Deny leaves no `ran.txt` and no observation event. ToolRegistry also rejects cwd escape and non-argv forms before spawn.

---

## Demo: interactive human Allow

Real TTY: run package script human-allow (type y or N at the prompt).

CI-safe recorded proof: pipe a y answer into CLI scenario human-allow (stdin is not a TTY). Opens transcripts/human-allow.jsonl with the same approval allow/deny shape FixedGate writes. Automated scenarios (allow, deny, run-allow, ...) still use FixedGate so tests never hang. Unit tests inject scriptedAsk(["y"]) / scriptedAsk(["n"]) into InteractiveGate.

---


## Demo: JSONL resume (after observation)

Wipe-per-run stays the default (`allow`, `deny`, …). Resume opts in:

```text
node --experimental-strip-types src/cli.ts resume
# or package script: resume
```

Seeds `transcripts/resume.jsonl` from `test/fixtures/interrupted-after-observation.jsonl` (user → allowed write → observation, no stop), pre-writes `workspace/hello.txt` with bytes `ok`, then continues. Journals a `resume` event, FakeModel stops without proposing another write, harness proves exact bytes. Resuming a transcript that already ends in `stop` or `failure` is refused with no journal mutation.


## Demo: memory kinds (working / episode / durable)

```text
node --experimental-strip-types src/cli.ts memory
# or package script: memory
```

FakeModel mode `memory` remembers the proof bytes in **episode**, keeps a distinct **working** scratch and a same-key **durable** value, writes `hello.txt` from the recalled episode note, then on the next step recalls episode again before stop. The journal records `memory` events (`remember` / `recall`) in `transcripts/memory.jsonl`. Kinds are separate maps — same key does not collide. Durable can optionally persist under `workspace/.memory/durable.json`. This is teaching memory, not a RAG product.

---

## Demo: basic TUI (event projection)

```text
node --experimental-strip-types src/cli.ts tui
# or package script: tui
```

Runs the FakeModel allow path with `EventProjector` hooked via `runAgent({ onEvent })`. stdout shows tagged sections for task, model decisions, tool requests, gate allow/deny, observations, proof, and stop. The same objects land in `transcripts/tui.jsonl`. Optional ANSI when stdout is a TTY; plain text otherwise. This is a journal projection, not a product chrome TUI (no ink/blessed).

---

## package.json (this freeze)

```json
{
  "name": "harness-from-scratch",
  "private": true,
  "type": "module",
  "scripts": {
    "demo": "node --experimental-strip-types src/cli.ts allow",
    "human-allow": "node --experimental-strip-types src/cli.ts human-allow",
    "resume": "node --experimental-strip-types src/cli.ts resume",
    "memory": "node --experimental-strip-types src/cli.ts memory",
    "tui": "node --experimental-strip-types src/cli.ts tui",
    "live": "node --experimental-strip-types src/cli.ts live",
    "test": "node --experimental-strip-types --test test/harness.test.ts"
  },
  "engines": { "node": ">=22" }
}
```

---

## What Part 1 proves / refuses

**Proves**

- Clean Model boundary (Fake and live share it).
- Explicit task, decision, Allow (FixedGate or InteractiveGate), registered write or argv-only run_command, observation, stop.
- Interactive human Allow via InteractiveGate (TTY or piped y/N); FixedGate kept for automated tests.
- Independent exact-byte verification and a wiped-per-run JSONL transcript (default).
- JSONL resume: continue after last successful observation; terminal stop/failure refuses; no blind re-write.
- Memory kinds: working / episode / durable; FakeModel records a note and a later step recalls it; journal `memory` events.
- Basic TUI: event projection over the journal (live `onEvent` and/or replay); `transcripts/tui.jsonl`.
- Required Fake failure paths exit nonzero.
- Optional live HTTP when a key is present.
- Safe run_command: argv array only, spawn with shell false, cwd confined like write_file.

**Refuses on purpose (later parts)**

- Shell strings / `sh -c` / pipes-as-shell (argv-only is not a shell).
- Streaming, retries, concurrency, token accounting, product chrome TUI (ink/blessed), RAG / embeddings / hybrid search.
- OS sandbox (path/cwd confinement is string-prefix only).

Code series complete in this repo through basic TUI (D12). Memory kinds are D11. Replay/resume is D10. Next outside this tree: public GitHub + articles (parent owns).

---

## Series status

| Part / slice | In-repo article | Status |
| --- | --- | --- |
| 1 — Loop, FakeModel, optional live guest | docs/articles/part-1.md | Runnable freeze; X publish held for Ashish cut |
| Slice — Safe argv-only run_command | docs/DECISIONS.md D8 | On disk; FakeModel + tests green |
| Slice — Interactive Allow | docs/DECISIONS.md D9 | On disk; FixedGate for CI, InteractiveGate + piped human-allow.jsonl |
| Slice — JSONL replay/resume | docs/DECISIONS.md D10 | On disk; wipe default; resume after observation |
| Slice — Memory kinds | docs/DECISIONS.md D11 | On disk; working / episode / durable + memory.jsonl |
| Slice — Basic TUI | docs/DECISIONS.md D12 | On disk; event projection + tui.jsonl; series code complete |

This is a teaching harness. It is not DeepHarness, not a product ship, and not a claim that you should replace Claude Code or Cursor.

