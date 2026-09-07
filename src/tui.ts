/**
 * Basic TUI as an event projection over the JSONL journal.
 *
 * Not a product UI (no ink/blessed/full-screen chrome). Reads harness events
 * live via onEvent and/or replays a transcript, and prints clear stdout sections.
 * Optional ANSI that degrades cleanly when stdout is not a TTY.
 */

export type JournalEvent = {
  event: string;
  task?: string;
  step?: number;
  content?: string;
  tool?: string;
  path?: string;
  argv?: string[];
  cwd?: string;
  result?: string;
  answer?: string;
  error?: string;
  op?: string;
  kind?: string;
  key?: string;
  value?: string;
  found?: boolean;
  expectedHex?: string;
  actualHex?: string;
  exactBytes?: boolean;
  fromStep?: number;
  observationCount?: number;
  decision?: { kind?: string; tool?: string; answer?: string };
  [key: string]: unknown;
};

export type ProjectorOptions = {
  /** Sink for each rendered line. Defaults to console.log. */
  write?: (line: string) => void;
  /** Force ANSI on/off. Default: detect process.stdout.isTTY. */
  useAnsi?: boolean;
};

const RESET = "\u001b[0m";
const DIM = "\u001b[2m";
const BOLD = "\u001b[1m";
const CYAN = "\u001b[36m";
const GREEN = "\u001b[32m";
const RED = "\u001b[31m";
const YELLOW = "\u001b[33m";
const MAGENTA = "\u001b[35m";

function paint(enabled: boolean, color: string, text: string): string {
  if (!enabled) return text;
  return `${color}${text}${RESET}`;
}

/** Pure: one journal event → zero or more display lines (no side effects). */
export function projectEvent(event: JournalEvent, useAnsi = false): string[] {
  const tag = (label: string, color: string) => paint(useAnsi, color, `[${label}]`);
  const step = typeof event.step === "number" ? ` step=${event.step}` : "";

  switch (event.event) {
    case "user":
      return [
        paint(useAnsi, BOLD, "=== harness run ==="),
        `${tag("task", CYAN)} ${event.task ?? ""}`
      ];
    case "resume":
      return [
        `${tag("resume", YELLOW)} fromStep=${event.fromStep ?? "?"} observations=${event.observationCount ?? "?"}`
      ];
    case "memory": {
      const detail =
        event.op === "remember"
          ? `${event.kind}/${event.key}=${JSON.stringify(event.value ?? "")}`
          : `${event.kind}/${event.key} found=${event.found === true}${
              event.found === true ? ` value=${JSON.stringify(event.value ?? "")}` : ""
            }`;
      return [`${tag("memory", MAGENTA)}${step} ${event.op ?? "?"} ${detail}`];
    }
    case "model_decision": {
      const d = event.decision;
      if (d?.kind === "stop") {
        return [`${tag("model", CYAN)}${step} stop → ${d.answer ?? ""}`];
      }
      if (d?.kind === "tool") {
        return [`${tag("model", CYAN)}${step} tool → ${d.tool ?? "?"}`];
      }
      return [`${tag("model", CYAN)}${step} ${JSON.stringify(d ?? {})}`];
    }
    case "tool_request": {
      if (event.tool === "write_file") {
        return [
          `${tag("tool?", YELLOW)}${step} write_file path=${event.path ?? "?"} content=${JSON.stringify(event.content ?? "")}`
        ];
      }
      if (event.tool === "run_command") {
        return [
          `${tag("tool?", YELLOW)}${step} run_command argv=${JSON.stringify(event.argv ?? [])} cwd=${event.cwd ?? "?"}`
        ];
      }
      return [`${tag("tool?", YELLOW)}${step} ${event.tool ?? "?"}`];
    }
    case "approval": {
      const result = String(event.result ?? "?");
      const color = result === "allow" ? GREEN : RED;
      return [`${tag("gate", color)}${step} ${result}`];
    }
    case "observation":
      return [`${tag("obs", GREEN)}${step} ${event.content ?? ""}`];
    case "proof":
      return [
        `${tag("proof", GREEN)} exactBytes=${event.exactBytes === true} expected=${event.expectedHex ?? "?"} actual=${event.actualHex ?? "?"}`
      ];
    case "stop":
      return [
        `${tag("stop", GREEN)}${step} ${event.answer ?? ""}`,
        paint(useAnsi, DIM, "=== done ===")
      ];
    case "failure":
      return [
        `${tag("fail", RED)} ${event.error ?? ""}`,
        paint(useAnsi, DIM, "=== failed ===")
      ];
    default:
      return [`${tag(event.event, DIM)}${step}`];
  }
}

/** Live / replay projector: journal events → terminal lines. */
export class EventProjector {
  private readonly write: (line: string) => void;
  private readonly useAnsi: boolean;
  private readonly lines: string[] = [];

  constructor(options: ProjectorOptions = {}) {
    this.write = options.write ?? ((line: string) => console.log(line));
    this.useAnsi =
      options.useAnsi ??
      (typeof process !== "undefined" && Boolean(process.stdout?.isTTY));
  }

  /** Callback compatible with runAgent({ onEvent }). */
  onEvent = (raw: object): void => {
    const event = raw as JournalEvent;
    for (const line of projectEvent(event, this.useAnsi)) {
      this.lines.push(line);
      this.write(line);
    }
  };

  /** Replay a full transcript (no live harness). */
  projectAll(events: JournalEvent[]): string[] {
    const out: string[] = [];
    for (const event of events) {
      const rendered = projectEvent(event, this.useAnsi);
      out.push(...rendered);
      for (const line of rendered) this.write(line);
    }
    this.lines.push(...out);
    return out;
  }

  /** Lines emitted so far (for tests). */
  getLines(): readonly string[] {
    return this.lines;
  }
}
