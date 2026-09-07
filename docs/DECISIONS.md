# Decision record: harness-from-scratch (Part 1 + run_command + InteractiveGate + JSONL resume + memory kinds + basic TUI)

Status: Part 1 freeze remains green (Allow write → exact-byte proof). Covers safe argv-only `run_command` (D8), interactive human Allow (D9), JSONL replay/resume (D10), memory kinds (D11), and basic TUI event projection (D12).

This record is for the teaching tree only. It is not a DeepHarness design doc and it does not claim a shipped RuntimeKernel.

## D1. Node 22 + TypeScript strip-types, zero dependencies

Context: I needed a loop I could run without an install step, a compiler, or an API key. The proof is filesystem + JSONL + a test runner. Those already exist in Node.

Decision: Node >= 22, ESM, --experimental-strip-types, package.json with no dependencies and no devDependencies. Tests via node:test. Proof script pins /workspace/bin/node-v22.23.2-linux-x64/bin/node because system Node on this box is v20.19.2 and cannot strip types.

Consequences: the tree is short TypeScript files you can read in one sitting. The cost is a Node 22 pin. Bun, Rust, and Python were postponed until a measured problem (startup, isolation, evals) shows up. Types are erased, not compiled, so we stay on the erasable subset.

## D2. FakeModel first

Context: a real provider would have mixed loop bugs with HTTP, keys, parsing, and flaky tokens. The Model interface is one method: decide(messages, tools) -> Decision. I needed cooperate, throw, never stop, and (this slice) propose run_command.

Decision: FakeModel with modes ok, error, loop, and run. No network. ok hardcodes write_file hello.txt / ok. run proposes argv-only node -e that writes hello.txt and ran.txt inside the workspace. A later HTTP client implements the same Model interface.

Consequences: the loop is proven without a key. The model is a scripted actor, not a provider. Do not read FakeModel as prompt parsing or tool-choice.

## D3. FixedGate instead of a prompt

Context: Allow before mutation is the law. An interactive TTY would have mixed UI bugs with the loop. I still needed deny and timeout to be first-class GateResult values, not after-the-fact log lines.

Decision: ApprovalGate.check returns allow, deny, or timeout for any ToolDecision (write_file or run_command). FixedGate stores the result in the constructor and ignores the decision. The loop journals tool_request, then approval, then either tools.call or throw. Timeout is this enum, not a wall-clock race.

Consequences: deny and timeout transcripts are real and exit nonzero without writing or spawning. FixedGate is the non-interactive gate for automated tests. Interactive Allow is InteractiveGate (D9) — do not describe FixedGate as interactive Allow.

## D4. Exact-byte verify owns done

Context: a StopDecision.answer is prose. DeepHarness and grok-kit both treat done as evidence, not a sentence. The v0 task is Create hello.txt containing exactly ok. The bytes of ok are 6f6b.

Decision: on kind stop, runAgent reads workspace/hello.txt itself. Missing file throws. Bytes that are not Buffer.from("ok") throw. Only then it journals proof with expectedHex 6f6b, actualHex, exactBytes true, then stop. The missing-proof scenario sets ToolRegistry actuallyWrite false so observation can succeed while disk does not. run_command allow satisfies the same proof by writing hello.txt from the child process. Tests and run-proof.sh read the same file again after the process exits.

Consequences: done is independent of the model sentence. The verifier is hardcoded to hello.txt / ok for v0. That is a known sharp edge, not a general proof engine. Observation is not proof, which missing-proof exists to show.

## D5. JSONL journal, wiped per run (default)

Context: this-run evidence has to be grepable and append-only. Node fs.appendFile writing one JSON object plus newline is enough for teaching demos.

Decision: by default runAgent deletes the transcript at start, then appends user, model_decision, tool_request, approval, observation, proof, stop, or failure. One file per CLI scenario: transcripts/allow.jsonl, transcripts/run-allow.jsonl, and friends. tool_request records absolute path (write_file) or argv+cwd (run_command) before the gate, so deny still leaves a request on disk. Wipe-per-run remains the default so demos stay easy to re-run.

Consequences: the Allow transcript is the teaching artifact for a single bounded loop. Resume (D10) opts in via `resume: true` and appends to the same file instead of wiping. Cross-run **durable** memory is D11 (optional file), separate from the wipe-per-run journal.

## D6. What we postponed

Next on purpose (Ashish series order): public GitHub + articles. Code series complete through D12 (basic TUI). Memory kinds are D11. Replay/resume is D10.

Refused for this tree (and not secretly started): product chrome TUI (ink/blessed), OS sandbox, shell-string tools, retries, failover, concurrency, token accounting, RAG / embeddings, DeepHarness RuntimeKernel port, grok-kit runtime, multi-agent, invented pass rates.

Lesson that walks the Part 1 freeze: /workspace/article/harness-series/PART-1-LESSON.md. Reproduce with ./run-proof.sh in this directory.

## D7. Real client is a second Model guest

Context: Part 1 freeze proved the loop with FakeModel only. Readers also need to feel the same Allow → write_file → exact-byte path against a real OpenAI-compatible HTTP endpoint, without turning the proof into an SDK demo or mixing flake into CI.

Decision: Add OpenAICompatibleClient in src/openaiCompatible.ts implementing the same Model interface. HTTP only: POST `${base}/v1/chat/completions` via fetch, Bearer OPENAI_API_KEY (or OPENROUTER_API_KEY via clientFromEnv), optional OPENAI_BASE_URL (default https://api.openai.com) and OPENAI_MODEL (default gpt-4o-mini). Map tool_calls to WriteDecision / RunDecision and assistant text to StopDecision; track tool_call_id for tool messages. clientFromEnv() returns null when neither OPENAI_API_KEY nor OPENROUTER_API_KEY is set. CLI scenario live and run-proof.sh treat missing key as skip (exit 0 / echo), never as invented success. FakeModel tests remain mandatory and keyless.

Consequences: FakeModel stays the deterministic teaching actor. The live client is a guest behind the same boundary — no streaming, retries, SDK, interactive gate, or Decision-shape breakage. CI stays green without a key; with OPENAI_API_KEY or OPENROUTER_API_KEY set, live-allow.jsonl is recorded under the same proof rules.

## D8. Safe argv-only run_command (this slice)

Context: a coding harness eventually needs to run programs, but a shell string (`sh -c`, pipes, redirection) turns Allow into an open-ended interpreter. Ashish order: ship safe command before memory; interactive Allow can reuse the same gate over ToolDecision.

Decision: ToolRegistry exposes run_command beside write_file. Arguments are `{ argv: string[]; cwd?: string }` only — never a shell command string. Execution is `child_process.spawn(file, args, { shell: false, cwd })`. cwd defaults to the workspace root and uses the same resolve + prefix escape check as write_file paths. Non-array / empty / non-string argv throws before spawn. FixedGate still Allow/Deny/Timeout. FakeModel mode `run` plus CLI scenarios `run-allow` / `run-deny`. Tests cover allow success (exact-byte proof + ran.txt), deny never spawns (no ran.txt, no observation), cwd escape rejected, non-argv rejected.

Consequences: run_command is a registered tool behind the same ApprovalGate as writes. It is not a shell. It is not an OS sandbox. Interactive Allow is D9; replay is D10; memory is D11; basic TUI is D12.

## D9. InteractiveGate human Allow (this slice)

Context: Part 1 used FixedGate so deny/timeout could be proven without a TTY. The series next needed a real human y/N before mutation tools, while CI must stay non-flaky (no hanging on a prompt).

Decision: Add InteractiveGate implementing the same ApprovalGate.check returning GateResult. It reads one line via an injectable AskFn. Answers y or yes become allow; anything else (including empty or EOF mapped to n) becomes deny. Timeout stays a FixedGate or scripted GateResult. InteractiveGate does not invent wall-clock timeout. createReadlineAsk wraps node readline over stdin/stdout (TTY prompt or piped answer). scriptedAsk is for unit tests. CLI scenario human-allow uses InteractiveGate plus FakeModel ok; automated scenarios keep FixedGate. Tests cover injected allow/deny via scriptedAsk, plus a CI-safe recorded proof that pipes y into the human-allow CLI and writes transcripts/human-allow.jsonl with the same approval event shape. Deny never reaches the tool registry call.

Consequences: human Allow is real and journaled. FixedGate remains the default for scripted scenarios so tests and the proof script never block on a TTY. Replay/resume is D10; memory is D11; basic TUI is D12.

## D10. JSONL replay/resume after last successful observation (this slice)

Context: Ashish series order puts replay before memory. Teaching demos still need wipe-per-run by default. Resume must reconstruct enough messages to continue the loop without blindly re-running an already-allowed, already-observed write.

Decision: `RunOptions.resume` (default false) keeps wipe-per-run for demos. When true, runAgent loads the existing JSONL, refuses if the last meaningful event is `stop` or `failure` (honest no-op — transcript unchanged), refuses if the checkpoint is not a completed `observation` (incomplete tool_request/approval must not re-fire), reconstructs `messages` from the user event plus every observation content, journals `{ event: "resume", fromStep, observationCount, task }`, and continues the step loop from `maxStep + 1` appending to the same file. Fixture: `test/fixtures/interrupted-after-observation.jsonl`. CLI scenario `resume` seeds `transcripts/resume.jsonl` from that fixture (with workspace path rewritten) and pre-writes `hello.txt` / `ok` so proof passes without a second write. FakeModel already stops once a tool message exists, so resume naturally does not re-propose write_file.

Consequences: resume is tiny and honest. It is not crash recovery for mid-tool execution, not a session product, and not the durable memory store (that is D11). Terminal transcripts stay terminal. Fresh `allow` demos still wipe. Tests lock (1) fresh allow, (2) resume-from-observation → stop/proof with no post-resume tool_request, (3) resume of stop/failure refuses without mutating the journal.

## D11. Memory kinds: working / episode / durable (this slice)

Context: Ashish series order puts memory kinds after replay. Teaching needs a clear vocabulary without becoming DeepHarness SessionMemoryStore, hybrid search, or a RAG product. The proof is: write a note of one kind, a later step reads it, kinds stay distinct, and existing Allow/deny/run_command/human-allow/resume proofs stay green.

Decision: Add `src/memory.ts` with three kinds max — `working` (this-run scratch), `episode` (this-run notes across steps), `durable` (optional JSON file under `workspace/.memory/durable.json`). API is key lookup only: `remember` / `recall` / `list`. `runAgent` accepts optional `memory`, loads durable, clears working+episode on fresh runs (not on resume), and journals `{ event: "memory", step, op, kind, key, ... }` around `model.decide`. FakeModel mode `memory` remembers episode `proof-bytes=ok` (plus distinct working/durable values under related keys), writes `hello.txt` from the recalled episode value, and on the next step recalls episode again before stop. CLI scenario `memory` → `transcripts/memory.jsonl`.

Consequences: memory is harness state the FakeModel can use across steps, not a gated tool and not embeddings. Durable outlives the process when a path is set; working and episode do not. Basic TUI is D12. Do not invent hybrid search or archival consolidation here.


## D12. Basic TUI as event projection (this slice)

Context: Ashish series order puts basic TUI last among code features. Teaching needs a readable live view of the same JSONL events the journal already records — steps, tool requests, allow/deny, observations, memory notes, proof/stop — without becoming a product terminal UI.

Decision: Add `src/tui.ts` with pure `projectEvent` plus `EventProjector` that turns journal objects into stdout lines (optional ANSI that degrades without a TTY). Wire optional `RunOptions.onEvent` in `runAgent` so each append also notifies the projector; proof semantics unchanged. CLI scenario `tui` (package script `tui`) runs FakeModel allow with the projector on and writes `transcripts/tui.jsonl`. No ink, blessed, or other TUI deps. Zero new package.json dependencies.

Consequences: the TUI is a projection of the journal, not a second source of truth. Replay from JSONL and live `onEvent` share the same renderer. Refused: full-screen chrome product TUI, mouse, panes, ink/blessed. Series code complete once proofs stay green; public GitHub + articles remain the parent's next step.
