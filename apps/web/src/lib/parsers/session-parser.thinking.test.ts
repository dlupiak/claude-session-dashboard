import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { parseDetail } from "./session-parser";

const OWN = "own-0000";
const MODEL = "claude-opus-4-6";

interface Opts {
  thinking?: number;
  effort?: string;
}

function assistant(
  requestId: string,
  outputTokens: number,
  { thinking, effort }: Opts = {},
): string {
  return JSON.stringify({
    type: "assistant",
    timestamp: "2026-01-01T10:00:00Z",
    sessionId: OWN,
    requestId,
    ...(effort !== undefined && { effort }),
    message: {
      id: `msg-${requestId}`,
      model: MODEL,
      content: [{ type: "text", text: "ok" }],
      usage: {
        input_tokens: 10,
        output_tokens: outputTokens,
        ...(thinking !== undefined && {
          output_tokens_details: { thinking_tokens: thinking },
        }),
      },
    },
  });
}

describe("parseDetail thinking tokens and effort", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "test-thinking-"));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  function write(
    lines: string[],
    subagents: Record<string, string[]> = {},
  ): string {
    const filePath = path.join(tempDir, `${OWN}.jsonl`);
    fs.writeFileSync(filePath, lines.join("\n"), "utf-8");
    for (const [agentId, agentLines] of Object.entries(subagents)) {
      const dir = path.join(tempDir, OWN, "subagents");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, `agent-${agentId}.jsonl`),
        agentLines.join("\n"),
        "utf-8",
      );
    }
    return filePath;
  }

  const parse = (filePath: string) =>
    parseDetail(filePath, OWN, "/proj", "proj");

  it("sums thinking across requests, total and per model", async () => {
    const detail = await parse(
      write([
        assistant("r1", 50, { thinking: 20 }),
        assistant("r2", 60, { thinking: 30 }),
        assistant("r3", 5),
      ]),
    );
    expect(detail.requests?.map((r) => r.usage.thinkingTokens)).toEqual([
      20, 30, undefined,
    ]);
    expect(detail.totalTokens.thinkingTokens).toBe(50);
    expect(detail.tokensByModel[MODEL].thinkingTokens).toBe(50);
  });

  it("leaves thinkingTokens undefined when the field is absent", async () => {
    const detail = await parse(write([assistant("r1", 50)]));
    expect(detail.requests?.[0].usage.thinkingTokens).toBeUndefined();
    expect(detail.totalTokens.thinkingTokens).toBeUndefined();
    expect(detail.tokensByModel[MODEL].thinkingTokens).toBeUndefined();
  });

  it("keeps the larger output and thinking when a later line repeats the request", async () => {
    const detail = await parse(
      write([
        assistant("r1", 10, { thinking: 4 }),
        assistant("r1", 90, { thinking: 70 }),
      ]),
    );
    expect(detail.requests).toHaveLength(1);
    expect(detail.requests?.[0].usage.outputTokens).toBe(90);
    expect(detail.requests?.[0].usage.thinkingTokens).toBe(70);
    expect(detail.totalTokens.thinkingTokens).toBe(70);
  });

  it("records effort per request", async () => {
    const detail = await parse(
      write([
        assistant("r1", 5, { effort: "high" }),
        assistant("r2", 5, { effort: "low" }),
        assistant("r3", 5),
      ]),
    );
    expect(detail.requests?.map((r) => r.effort)).toEqual([
      "high",
      "low",
      undefined,
    ]);
  });

  it("keeps the first effort seen on repeated lines", async () => {
    const detail = await parse(
      write([
        assistant("r1", 5, { effort: "high" }),
        assistant("r1", 50, { effort: "low" }),
      ]),
    );
    expect(detail.requests?.[0].effort).toBe("high");
    expect(detail.requests?.[0].usage.outputTokens).toBe(50);
  });

  it("fills effort from a later line when the first lacked it", async () => {
    const detail = await parse(
      write([assistant("r1", 5), assistant("r1", 5, { effort: "medium" })]),
    );
    expect(detail.requests?.[0].effort).toBe("medium");
  });

  it("records effort and thinking from subagent transcripts", async () => {
    const detail = await parse(
      write([assistant("m1", 5)], {
        a1: [assistant("s1", 40, { thinking: 15, effort: "xhigh" })],
      }),
    );
    const sub = detail.requests?.find((r) => r.source === "subagent");
    expect(sub?.effort).toBe("xhigh");
    expect(sub?.usage.thinkingTokens).toBe(15);
    expect(detail.totalTokens.thinkingTokens).toBe(15);
  });
});
