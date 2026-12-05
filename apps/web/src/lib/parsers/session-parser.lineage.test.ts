import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { parseDetail, foreignSessionId } from "./session-parser";

const OWN = "own-0000";
const MODEL = "claude-opus-4-6";

function assistant(
  requestId: string,
  outputTokens: number,
  sessionId?: string,
): string {
  return JSON.stringify({
    type: "assistant",
    timestamp: "2026-01-01T10:00:00Z",
    ...(sessionId !== undefined && { sessionId }),
    requestId,
    message: {
      id: `msg-${requestId}`,
      model: MODEL,
      content: [{ type: "text", text: "ok" }],
      usage: { input_tokens: 10, output_tokens: outputTokens },
    },
  });
}

function derivedFrom(id: string, via?: string): string {
  return JSON.stringify({
    type: "derived-from",
    sessions: [{ id, ...(via && { via }) }],
  });
}

describe("parseDetail fork/resume lineage", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "test-lineage-"));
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

  it("has no lineage fields when nothing is foreign", async () => {
    const detail = await parse(
      write([assistant("r1", 5, OWN), assistant("r2", 7)]),
    );
    expect(detail.ownTokensByModel).toBeUndefined();
    expect(detail.ownTokens).toBeUndefined();
    expect(detail.parentSession).toBeUndefined();
    expect(detail.requests).toHaveLength(2);
    for (const r of detail.requests ?? [])
      expect(r.originSessionId).toBeUndefined();
  });

  it("marks copied requests, splits own tokens, and falls back to the history parent", async () => {
    const detail = await parse(
      write([
        assistant("c1", 100, "parent-0000"),
        assistant("c2", 200, "parent-0000"),
        assistant("o1", 5, OWN),
      ]),
    );
    const origin = Object.fromEntries(
      (detail.requests ?? []).map((r) => [r.requestId, r.originSessionId]),
    );
    expect(origin).toEqual({
      c1: "parent-0000",
      c2: "parent-0000",
      o1: undefined,
    });
    expect(detail.ownTokensByModel?.[MODEL].outputTokens).toBe(5);
    expect(detail.ownTokensByModel?.[MODEL].inputTokens).toBe(10);
    expect(detail.ownTokens?.outputTokens).toBe(5);
    expect(detail.ownTokens?.inputTokens).toBe(10);
    expect(detail.tokensByModel[MODEL].outputTokens).toBe(305);
    expect(detail.tokensByModel[MODEL].inputTokens).toBe(30);
    expect(detail.parentSession).toEqual({
      sessionId: "parent-0000",
      via: "history",
    });
  });

  it("uses the last foreign session id in a chain", async () => {
    const detail = await parse(
      write([
        assistant("g1", 1, "grand-0000"),
        assistant("p1", 2, "parent-0000"),
        assistant("o1", 3, OWN),
      ]),
    );
    expect(detail.parentSession).toEqual({
      sessionId: "parent-0000",
      via: "history",
    });
  });

  it("treats only copied subagent lines as inherited", async () => {
    const detail = await parse(
      write([assistant("o1", 3, OWN)], {
        a0001: [
          assistant("sa-copied", 50, "parent-0000"),
          assistant("sa-own", 9, OWN),
        ],
      }),
    );
    const subs = (detail.requests ?? []).filter((r) => r.source === "subagent");
    const origin = Object.fromEntries(
      subs.map((r) => [r.requestId, r.originSessionId]),
    );
    expect(origin).toEqual({ "sa-copied": "parent-0000", "sa-own": undefined });
    expect(detail.ownTokensByModel?.[MODEL].outputTokens).toBe(12);
    expect(detail.tokensByModel[MODEL].outputTokens).toBe(62);
  });

  it("reads a launch derived-from record without inherited requests", async () => {
    const detail = await parse(
      write([derivedFrom("parent-0000", "launch"), assistant("o1", 3, OWN)]),
    );
    expect(detail.parentSession).toEqual({
      sessionId: "parent-0000",
      via: "launch",
    });
    expect(detail.ownTokensByModel).toBeUndefined();
  });

  it("defaults via to unknown and ignores a derived-from pointing at itself", async () => {
    const self = await parse(
      write([derivedFrom(OWN, "compact"), assistant("o1", 3, OWN)]),
    );
    expect(self.parentSession).toBeUndefined();

    const noVia = await parse(
      write([derivedFrom("parent-0000"), assistant("o1", 3, OWN)]),
    );
    expect(noVia.parentSession).toEqual({
      sessionId: "parent-0000",
      via: "unknown",
    });
  });

  it("prefers derived-from over the copied-line fallback", async () => {
    const detail = await parse(
      write([
        derivedFrom("parent-0000", "launch"),
        assistant("c1", 1, "other-0000"),
        assistant("o1", 3, OWN),
      ]),
    );
    expect(detail.parentSession).toEqual({
      sessionId: "parent-0000",
      via: "launch",
    });
    expect(detail.ownTokensByModel?.[MODEL].outputTokens).toBe(3);
  });
});

describe("foreignSessionId", () => {
  it("returns only a non-empty id different from the own one", () => {
    expect(foreignSessionId({ type: "user" }, OWN)).toBeUndefined();
    expect(
      foreignSessionId({ type: "user", sessionId: "" }, OWN),
    ).toBeUndefined();
    expect(
      foreignSessionId({ type: "user", sessionId: OWN }, OWN),
    ).toBeUndefined();
    expect(
      foreignSessionId({ type: "user", sessionId: "parent-0000" }, OWN),
    ).toBe("parent-0000");
  });
});
