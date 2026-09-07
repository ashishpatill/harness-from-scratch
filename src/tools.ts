import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import type { ToolDecision, ToolSpec } from "./contracts.ts";

function assertInsideWorkspace(root: string, target: string, label: string): void {
  if (target !== root && !target.startsWith(root + sep)) {
    throw new Error(`${label} escapes workspace`);
  }
}

function assertSafeArgv(argv: unknown): asserts argv is string[] {
  if (!Array.isArray(argv) || argv.length === 0) {
    throw new Error("run_command requires non-empty argv array");
  }
  if (!argv.every((part) => typeof part === "string")) {
    throw new Error("run_command argv elements must be strings");
  }
}

function runArgv(argv: string[], cwd: string): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(argv[0]!, argv.slice(1), {
      cwd,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer | string) => {
      stdout += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer | string) => {
      stderr += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", (code) => {
      resolvePromise({ exitCode: code ?? 1, stdout, stderr });
    });
  });
}

export class ToolRegistry {
  readonly specs: ToolSpec[] = [
    { name: "write_file", description: "Write exact UTF-8 content inside the workspace" },
    {
      name: "run_command",
      description: "Run an argv-only process inside the workspace (no shell string)"
    }
  ];
  private readonly workspace: string;
  private readonly actuallyWrite: boolean;
  constructor(workspace: string, actuallyWrite = true) {
    this.workspace = workspace;
    this.actuallyWrite = actuallyWrite;
  }

  async call(decision: ToolDecision): Promise<string> {
    const root = resolve(this.workspace);
    if (decision.tool === "write_file") {
      const target = resolve(root, decision.arguments.path);
      assertInsideWorkspace(root, target, "path");
      if (this.actuallyWrite) {
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, Buffer.from(decision.arguments.content, "utf8"));
      }
      return JSON.stringify({ path: target, content: decision.arguments.content });
    }

    assertSafeArgv(decision.arguments.argv);
    const cwd = resolve(root, decision.arguments.cwd ?? ".");
    assertInsideWorkspace(root, cwd, "cwd");
    const result = await runArgv(decision.arguments.argv, cwd);
    return JSON.stringify({
      argv: decision.arguments.argv,
      cwd,
      exitCode: result.exitCode,
      stdout: result.stdout,
      stderr: result.stderr
    });
  }
}
