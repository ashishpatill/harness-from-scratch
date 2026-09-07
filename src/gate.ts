import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import type { ApprovalGate, GateResult, ToolDecision } from "./contracts.ts";

export class FixedGate implements ApprovalGate {
  private readonly result: GateResult;
  constructor(result: GateResult) {
    this.result = result;
  }
  async check(_decision: ToolDecision): Promise<GateResult> {
    return this.result;
  }
}

/** One-line ask used by InteractiveGate (injectable for tests). */
export type AskFn = (prompt: string) => Promise<string>;

function describeDecision(decision: ToolDecision): string {
  if (decision.tool === "write_file") {
    return `write_file path=${decision.arguments.path} content=${JSON.stringify(decision.arguments.content)}`;
  }
  const cwd = decision.arguments.cwd ?? ".";
  return `run_command argv=${JSON.stringify(decision.arguments.argv)} cwd=${cwd}`;
}

/**
 * Interactive human Allow/Deny. Reads one line via AskFn.
 * y/yes → allow; anything else (including empty / EOF → "n") → deny.
 * Does not invent timeout — that stays a FixedGate / scripted GateResult.
 */
export class InteractiveGate implements ApprovalGate {
  private readonly ask: AskFn;
  constructor(ask: AskFn) {
    this.ask = ask;
  }
  async check(decision: ToolDecision): Promise<GateResult> {
    const prompt = `Allow ${describeDecision(decision)}? [y/N] `;
    const line = await this.ask(prompt);
    const answer = line.trim().toLowerCase();
    if (answer === "y" || answer === "yes") return "allow";
    return "deny";
  }
}

/**
 * Real readline ask over stdin/stdout. Works for a TTY prompt and for piped
 * answers (e.g. printf 'y\\n' | … human-allow) so CI can record a proof
 * without hanging on a real terminal.
 */
export function createReadlineAsk(
  input: Readable = process.stdin,
  output: Writable = process.stdout
): AskFn {
  return (prompt) =>
    new Promise((resolve) => {
      const rl = createInterface({ input, output, terminal: Boolean((input as NodeJS.ReadStream).isTTY) });
      let settled = false;
      const finish = (answer: string) => {
        if (settled) return;
        settled = true;
        rl.close();
        resolve(answer);
      };
      rl.once("close", () => finish("n"));
      rl.question(prompt, (answer) => finish(answer));
    });
}

/** Scripted AskFn for unit tests (no TTY, no hang). */
export function scriptedAsk(answers: string[]): AskFn {
  let index = 0;
  return async (_prompt) => {
    const next = answers[index];
    index += 1;
    return next ?? "n";
  };
}
