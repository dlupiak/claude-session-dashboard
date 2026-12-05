import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { parseDetail, buildClaudeCodeCost } from "./session-parser";
import type { RawJsonlMessage } from "./types";

const OWN = "own-0000";
const FOREIGN = "parent-1111";
const MODEL = "claude-opus-4-6";

interface Usage {
  inputTokens?: number;
  outputTokens?: number;
  thinkingTokens?: number;
  cacheReadInputTokens?: number;
  cacheCreationInputTokens?: number;
  cacheCreationEphemeral5mInputTokens?: number;
  cacheCreationEphemeral1hInputTokens?: number;
  webSearchRequests?: number;
  costUSD?: number;
}

function costState(
  totalCostUSD: number,
  startTime: number | undefined,
  opts: { sessionId?: string; modelUsage?: Record<string, Usage> } = {},
): string {
  return JSON.stringify({
    type: "cost-state",
    sessionId: opts.sessionId ?? OWN,
    totalCostUSD,
    ...(startTime !== undefined && { startTime }),
    modelUsage: opts.modelUsage ?? {},
  });
}

function assistant(requestId: string): string {
  return JSON.stringify({
    type: "assistant",
    timestamp: "2026-01-01T10:00:00Z",
    sessionId: OWN,
    requestId,
    message: {
      id: `msg-${requestId}`,
      model: MODEL,
      content: [{ type: "text", text: "ok" }],
      usage: { input_tokens: 10, output_tokens: 5 },
    },
  });
}

describe("parseDetail cost-state", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "test-cost-state-"));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const parse = (lines: string[]) => {
    const filePath = path.join(tempDir, `${OWN}.jsonl`);
    fs.writeFileSync(filePath, lines.join("\n"), "utf-8");
    return parseDetail(filePath, OWN, "/proj", "proj");
  };

  it("leaves claudeCodeCost undefined without cost-state records", async () => {
    const detail = await parse([assistant("r1")]);
    expect(detail.claudeCodeCost).toBeUndefined();
  });

  it("keeps the last record per startTime", async () => {
    const detail = await parse([
      costState(1, 1000),
      costState(2.5, 1000),
      costState(4, 1000),
    ]);
    expect(detail.claudeCodeCost?.totalUSD).toBe(4);
    expect(detail.claudeCodeCost?.processCount).toBe(1);
    expect(detail.claudeCodeCost?.sharedProcess).toBe(false);
  });

  it("sums processes and maps the cache split fields into byModel", async () => {
    const detail = await parse([
      costState(1, 1000, {
        modelUsage: {
          [MODEL]: {
            inputTokens: 10,
            outputTokens: 20,
            thinkingTokens: 3,
            cacheReadInputTokens: 100,
            cacheCreationEphemeral5mInputTokens: 7,
            cacheCreationEphemeral1hInputTokens: 9,
            webSearchRequests: 1,
            costUSD: 1,
          },
        },
      }),
      costState(0.5, 1000), // superseded by the later record for startTime 1000
      costState(3, 1000, {
        modelUsage: {
          [MODEL]: {
            inputTokens: 10,
            outputTokens: 20,
            thinkingTokens: 3,
            cacheReadInputTokens: 100,
            cacheCreationEphemeral5mInputTokens: 7,
            cacheCreationEphemeral1hInputTokens: 9,
            webSearchRequests: 1,
            costUSD: 3,
          },
        },
      }),
      costState(2, 2000, {
        modelUsage: {
          [MODEL]: {
            inputTokens: 1,
            outputTokens: 2,
            thinkingTokens: 1,
            cacheReadInputTokens: 5,
            cacheCreationEphemeral5mInputTokens: 1,
            cacheCreationEphemeral1hInputTokens: 2,
            webSearchRequests: 2,
            costUSD: 2,
          },
          "claude-haiku-4-5": { inputTokens: 4, costUSD: 0.25 },
        },
      }),
    ]);
    const cc = detail.claudeCodeCost;
    expect(cc?.totalUSD).toBe(5);
    expect(cc?.processCount).toBe(2);
    expect(cc?.byModel[MODEL]).toEqual({
      costUSD: 5,
      inputTokens: 11,
      outputTokens: 22,
      thinkingTokens: 4,
      cacheReadInputTokens: 105,
      cacheCreation5mInputTokens: 8,
      cacheCreation1hInputTokens: 11,
      webSearchRequests: 3,
    });
    expect(cc?.byModel["claude-haiku-4-5"]).toMatchObject({
      inputTokens: 4,
      costUSD: 0.25,
      outputTokens: 0,
    });
  });

  it("marks a process shared when a copied parent record has the same startTime, without counting its cost", async () => {
    const detail = await parse([
      costState(100, 1000, { sessionId: FOREIGN }),
      costState(2, 1000),
    ]);
    expect(detail.claudeCodeCost?.totalUSD).toBe(2);
    expect(detail.claudeCodeCost?.processCount).toBe(1);
    expect(detail.claudeCodeCost?.sharedProcess).toBe(true);
  });

  it("does not mark shared when the copied record has a different startTime", async () => {
    const detail = await parse([
      costState(100, 5000, { sessionId: FOREIGN }),
      costState(2, 1000),
    ]);
    expect(detail.claudeCodeCost?.totalUSD).toBe(2);
    expect(detail.claudeCodeCost?.sharedProcess).toBe(false);
  });

  it("leaves claudeCodeCost undefined when only foreign records exist", async () => {
    const detail = await parse([
      costState(100, 1000, { sessionId: FOREIGN }),
      costState(200, 2000, { sessionId: FOREIGN }),
    ]);
    expect(detail.claudeCodeCost).toBeUndefined();
  });

  it("does not create turns or requests from cost-state lines", async () => {
    const withCost = await parse([
      assistant("r1"),
      costState(1, 1000),
      costState(9, 1000, { sessionId: FOREIGN }),
    ]);
    const without = await parse([assistant("r1")]);
    expect(withCost.requests).toHaveLength(1);
    expect(withCost.requests).toEqual(without.requests);
    expect(withCost.turns).toEqual(without.turns);
  });

  it("does not mark sharedProcess when both own and foreign cost-state lack startTime", async () => {
    const detail = await parse([
      assistant("r1"),
      costState(1, undefined),
      costState(9, undefined, { sessionId: FOREIGN }),
    ]);
    expect(detail.claudeCodeCost?.sharedProcess).toBe(false);
  });
});

describe("buildClaudeCodeCost", () => {
  const rec = (r: Partial<RawJsonlMessage>): RawJsonlMessage =>
    ({ type: "cost-state", ...r }) as RawJsonlMessage;

  it("returns undefined for no own records", () => {
    expect(buildClaudeCodeCost([], new Set())).toBeUndefined();
  });

  it("counts missing fields as 0", () => {
    const cc = buildClaudeCodeCost(
      [rec({ startTime: 1, modelUsage: { m: {} } }), rec({ startTime: 2 })],
      new Set(),
    );
    expect(cc?.totalUSD).toBe(0);
    expect(cc?.processCount).toBe(2);
    expect(cc?.byModel.m).toEqual({
      costUSD: 0,
      inputTokens: 0,
      outputTokens: 0,
      thinkingTokens: 0,
      cacheReadInputTokens: 0,
      cacheCreation5mInputTokens: 0,
      cacheCreation1hInputTokens: 0,
      webSearchRequests: 0,
    });
  });

  it("keys a record without startTime as 'unknown'", () => {
    const own = [rec({ totalCostUSD: 1 })];
    expect(buildClaudeCodeCost(own, new Set(["unknown"]))?.sharedProcess).toBe(
      true,
    );
    expect(buildClaudeCodeCost(own, new Set([1]))?.sharedProcess).toBe(false);
  });
});
