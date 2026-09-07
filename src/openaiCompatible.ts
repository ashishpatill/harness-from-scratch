import type { Decision, Message, Model, ToolSpec } from "./contracts.ts";

export type OpenAICompatibleOptions = {
  apiKey: string;
  baseUrl?: string; // default https://api.openai.com
  model?: string; // default gpt-4o-mini
  fetchImpl?: typeof fetch;
};

type ToolCall = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
};

type ChatMessage =
  | { role: "system" | "user" | "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

function parametersFor(toolName: string): object {
  if (toolName === "run_command") {
    return {
      type: "object",
      properties: {
        argv: { type: "array", items: { type: "string" }, description: "Executable plus args; no shell string" },
        cwd: { type: "string", description: "Optional cwd relative to workspace" }
      },
      required: ["argv"]
    };
  }
  return {
    type: "object",
    properties: {
      path: { type: "string" },
      content: { type: "string" }
    },
    required: ["path", "content"]
  };
}

export class OpenAICompatibleClient implements Model {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly fetchImpl: typeof fetch;
  private pendingToolCall: ToolCall | null = null;

  constructor(options: OpenAICompatibleOptions) {
    this.apiKey = options.apiKey;
    this.baseUrl = (options.baseUrl ?? "https://api.openai.com").replace(/\/$/, "");
    this.model = options.model ?? "gpt-4o-mini";
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async decide(messages: Message[], tools: ToolSpec[]): Promise<Decision> {
    const body = {
      model: this.model,
      messages: this.toChatMessages(messages, tools),
      tools: tools.map((tool) => ({
        type: "function",
        function: {
          name: tool.name,
          description: tool.description,
          parameters: parametersFor(tool.name)
        }
      })),
      tool_choice: "auto"
    };

    const response = await this.fetchImpl(`${this.baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.apiKey}`
      },
      body: JSON.stringify(body)
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`OpenAI-compatible HTTP ${response.status}: ${text.slice(0, 500)}`);
    }

    const json = (await response.json()) as {
      choices?: Array<{ message?: { content?: string | null; tool_calls?: ToolCall[] } }>;
      error?: { message?: string };
    };
    if (json.error?.message) throw new Error(`provider error: ${json.error.message}`);
    const message = json.choices?.[0]?.message;
    if (!message) throw new Error("provider returned no choices");

    const toolCalls = message.tool_calls ?? [];
    if (toolCalls.length > 0) {
      const call = toolCalls[0]!;
      this.pendingToolCall = call;
      let args: Record<string, unknown>;
      try {
        args = JSON.parse(call.function.arguments) as Record<string, unknown>;
      } catch {
        throw new Error(`model tool arguments were not JSON: ${call.function.arguments}`);
      }
      if (call.function.name === "write_file") {
        if (typeof args.path !== "string" || typeof args.content !== "string") {
          throw new Error("write_file requires string path and content");
        }
        return { kind: "tool", tool: "write_file", arguments: { path: args.path, content: args.content } };
      }
      if (call.function.name === "run_command") {
        if (!Array.isArray(args.argv) || !args.argv.every((part) => typeof part === "string")) {
          throw new Error("run_command requires argv string array");
        }
        const cwd = args.cwd;
        if (cwd !== undefined && typeof cwd !== "string") {
          throw new Error("run_command cwd must be a string when set");
        }
        return {
          kind: "tool",
          tool: "run_command",
          arguments: { argv: args.argv as string[], ...(typeof cwd === "string" ? { cwd } : {}) }
        };
      }
      throw new Error(`unsupported tool from model: ${call.function.name}`);
    }

    this.pendingToolCall = null;
    const answer = (message.content ?? "").trim() || "done";
    return { kind: "stop", answer };
  }

  private toChatMessages(messages: Message[], tools: ToolSpec[]): ChatMessage[] {
    const out: ChatMessage[] = [
      {
        role: "system",
        content:
          "You are a tiny coding agent. Use write_file or argv-only run_command when you must change the workspace. " +
          "Never pass a shell string to run_command — pass argv as a string array. " +
          "After a successful tool observation, stop with a short answer. Tools: " +
          tools.map((t) => t.name).join(", ") +
          "."
      }
    ];
    for (const message of messages) {
      if (message.role === "user") {
        out.push({ role: "user", content: message.content });
        continue;
      }
      const pending = this.pendingToolCall;
      if (!pending) {
        throw new Error("received tool observation without a prior tool_call from the model");
      }
      out.push({ role: "assistant", content: null, tool_calls: [pending] });
      out.push({ role: "tool", tool_call_id: pending.id, content: message.content });
    }
    return out;
  }
}

/** Returns null when neither OPENAI_API_KEY nor OPENROUTER_API_KEY is set. */
export function clientFromEnv(env: NodeJS.ProcessEnv = process.env): OpenAICompatibleClient | null {
  const openaiKey = env.OPENAI_API_KEY?.trim();
  const openrouterKey = env.OPENROUTER_API_KEY?.trim();
  const apiKey = openaiKey || openrouterKey;
  if (!apiKey) return null;
  const usingOpenRouter = !openaiKey && Boolean(openrouterKey);
  const baseUrl =
    env.OPENAI_BASE_URL?.trim() ||
    (usingOpenRouter ? "https://openrouter.ai/api" : undefined);
  const model =
    env.OPENAI_MODEL?.trim() ||
    (usingOpenRouter ? "inclusionai/ling-3.0-flash-fin:free" : undefined);
  return new OpenAICompatibleClient({ apiKey, baseUrl, model });
}
