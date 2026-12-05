import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { parseDetail } from "./session-parser";

const OWN = "own-0000";

const mainLines = [
  JSON.stringify({
    type: "assistant",
    timestamp: "2026-01-01T10:00:00Z",
    message: {
      model: "claude-opus-4-6",
      content: [
        {
          type: "tool_use",
          name: "Agent",
          id: "toolu_1",
          input: { subagent_type: "x", description: "d", model: "sonnet" },
        },
      ],
    },
  }),
  JSON.stringify({
    type: "user",
    timestamp: "2026-01-01T10:01:00Z",
    toolUseResult: { agentId: "abc" },
    message: {
      content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "done" }],
    },
  }),
];

const subagentLines = [1, 2].map((i) =>
  JSON.stringify({
    type: "assistant",
    timestamp: "2026-01-01T10:00:30Z",
    requestId: `req-${i}`,
    message: {
      id: `msg-${i}`,
      model: "claude-haiku-5-5",
      content: [{ type: "text", text: "ok" }],
      usage: { input_tokens: 10, output_tokens: 5 },
    },
  }),
);

describe("parseDetail subagent model", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "test-subagent-model-"));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  function write(subagents: Record<string, string[]> = {}): string {
    const filePath = path.join(tempDir, `${OWN}.jsonl`);
    fs.writeFileSync(filePath, mainLines.join("\n"), "utf-8");
    for (const [agentId, lines] of Object.entries(subagents)) {
      const dir = path.join(tempDir, OWN, "subagents");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `agent-${agentId}.jsonl`), lines.join("\n"), "utf-8");
    }
    return filePath;
  }

  const parse = (filePath: string) => parseDetail(filePath, OWN, "/proj", "proj");

  it("prefers the subagent transcript model over the requested alias", async () => {
    const detail = await parse(write({ abc: subagentLines }));
    expect(detail.agents).toHaveLength(1);
    expect(detail.agents[0].agentId).toBe("abc");
    expect(detail.agents[0].model).toBe("claude-haiku-5-5");
  });

  it("keeps the requested alias when no subagent file exists", async () => {
    const detail = await parse(write());
    expect(detail.agents).toHaveLength(1);
    expect(detail.agents[0].model).toBe("sonnet");
  });
});
