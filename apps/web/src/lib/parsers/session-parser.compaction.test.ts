import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { parseDetail, buildContextWindowData } from "./session-parser";

const SID = "own-0000";

function assistant(requestId: string, inputTokens: number): string {
  return JSON.stringify({
    type: "assistant",
    timestamp: "2026-01-01T10:00:00Z",
    requestId,
    message: {
      id: `msg-${requestId}`,
      model: "claude-opus-4-6",
      content: [{ type: "text", text: "ok" }],
      usage: { input_tokens: inputTokens, output_tokens: 5 },
    },
  });
}

function boundary(timestamp: string, compactMetadata?: object): string {
  return JSON.stringify({
    type: "system",
    subtype: "compact_boundary",
    timestamp,
    ...(compactMetadata && { compactMetadata }),
  });
}

describe("parseDetail compactions", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "test-compaction-"));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const parse = async (lines: string[]) => {
    const filePath = path.join(tempDir, `${SID}.jsonl`);
    fs.writeFileSync(filePath, lines.join("\n"), "utf-8");
    return parseDetail(filePath, SID, "/proj", "proj");
  };

  it("records two compactions with turnIndex, trigger and tokens", async () => {
    const detail = await parse([
      assistant("r1", 100),
      assistant("r2", 200),
      boundary("2026-01-01T10:01:00Z", {
        trigger: "auto",
        preTokens: 150000,
        postTokens: 20000,
      }),
      assistant("r3", 300),
      boundary("2026-01-01T10:02:00Z", {
        trigger: "manual",
        preTokens: 90000,
        postTokens: 10000,
      }),
    ]);
    expect(detail.contextWindow?.compactions).toEqual([
      {
        timestamp: "2026-01-01T10:01:00Z",
        turnIndex: 2,
        trigger: "auto",
        preTokens: 150000,
        postTokens: 20000,
      },
      {
        timestamp: "2026-01-01T10:02:00Z",
        turnIndex: 3,
        trigger: "manual",
        preTokens: 90000,
        postTokens: 10000,
      },
    ]);
  });

  it("defaults missing metadata fields to unknown/0", async () => {
    const detail = await parse([
      assistant("r1", 100),
      boundary("2026-01-01T10:01:00Z", {}),
    ]);
    expect(detail.contextWindow?.compactions).toEqual([
      {
        timestamp: "2026-01-01T10:01:00Z",
        turnIndex: 1,
        trigger: "unknown",
        preTokens: 0,
        postTokens: 0,
      },
    ]);
  });

  it("ignores compact_boundary without compactMetadata", async () => {
    const detail = await parse([
      assistant("r1", 100),
      boundary("2026-01-01T10:01:00Z"),
    ]);
    expect(detail.contextWindow?.compactions).toEqual([]);
  });

  it("does not count a compact_boundary copied from a parent session", async () => {
    const meta = { trigger: "auto", preTokens: 100, postTokens: 10 };
    const foreign = JSON.stringify({
      type: "system",
      subtype: "compact_boundary",
      timestamp: "2026-01-01T10:01:00Z",
      sessionId: "parent-0000",
      compactMetadata: meta,
    });
    const own = JSON.stringify({
      type: "system",
      subtype: "compact_boundary",
      timestamp: "2026-01-01T10:02:00Z",
      sessionId: SID,
      compactMetadata: meta,
    });
    const detail = await parse([assistant("r1", 100), foreign, own]);
    expect(detail.contextWindow?.compactions).toHaveLength(1);
    expect(detail.contextWindow?.compactions[0].timestamp).toBe(
      "2026-01-01T10:02:00Z",
    );
  });
});

describe("buildContextWindowData", () => {
  const snap = (turnIndex: number, contextSize: number) => ({
    turnIndex,
    timestamp: "t",
    contextSize,
    outputTokens: 1,
  });

  it("returns null when there are no snapshots", () => {
    expect(buildContextWindowData([], "claude-opus-4-6")).toBeNull();
  });

  it("uses first snapshot as firstRequestSize and has no autocompactBuffer", () => {
    const data = buildContextWindowData(
      [snap(0, 1000), snap(1, 5000)],
      "claude-opus-4-6",
    );
    expect(data).not.toBeNull();
    expect(data!.firstRequestSize).toBe(1000);
    expect(data!.currentContextSize).toBe(5000);
    expect(data!.messagesEstimate).toBe(4000);
    expect(data!.compactions).toEqual([]);
    expect("autocompactBuffer" in data!).toBe(false);
  });
});
