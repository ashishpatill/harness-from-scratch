export type WriteDecision = {
  kind: "tool";
  tool: "write_file";
  arguments: { path: string; content: string };
};

export type RunDecision = {
  kind: "tool";
  tool: "run_command";
  arguments: { argv: string[]; cwd?: string };
};

export type ToolDecision = WriteDecision | RunDecision;
export type StopDecision = { kind: "stop"; answer: string };
export type Decision = ToolDecision | StopDecision;
export type Message = { role: "user" | "tool"; content: string };

export interface Model {
  decide(messages: Message[], tools: ToolSpec[]): Promise<Decision>;
}

export type ToolSpec = { name: string; description: string };
export type GateResult = "allow" | "deny" | "timeout";
export interface ApprovalGate {
  check(decision: ToolDecision): Promise<GateResult>;
}
