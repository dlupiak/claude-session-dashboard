import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { parseDetail, toSessionEvent } from "./session-parser";
import type { RawJsonlMessage } from "./types";

const OWN = "own-0000";
const TS = "2026-01-01T10:00:00Z";

const prLink = (ts: string, extra: Record<string, unknown> = {}) => ({
  type: "pr-link",
  timestamp: ts,
  prNumber: 262,
  prUrl: "https://example.com/o/r/pull/262",
  prRepository: "o/r",
  ...extra,
});

const hook = (attachment: Record<string, unknown>) =>
  ({ type: "attachment", timestamp: TS, attachment }) as RawJsonlMessage;

describe("toSessionEvent", () => {
  it("maps pr-link to pull-request keeping an https url", () => {
    const e = toSessionEvent(prLink(TS) as RawJsonlMessage);
    expect(e?.kind).toBe("pull-request");
    expect(e?.label).toContain("#262");
    expect(e?.url).toBe("https://example.com/o/r/pull/262");
    expect(e?.timestamp).toBe(TS);
  });

  it("drops non-http(s) urls", () => {
    const e = toSessionEvent(
      prLink(TS, { prUrl: "javascript:alert(1)" }) as RawJsonlMessage,
    );
    expect(e?.kind).toBe("pull-request");
    expect(e?.url).toBeUndefined();
  });

  it("maps compact_boundary to compaction", () => {
    const e = toSessionEvent({
      type: "system",
      subtype: "compact_boundary",
      timestamp: TS,
      compactMetadata: { trigger: "auto", preTokens: 394000, postTokens: 40000 },
    } as RawJsonlMessage);
    expect(e?.kind).toBe("compaction");
    expect(e?.label).toContain("Auto");
  });

  it("maps model_refusal_fallback to refusal without leaking text", () => {
    const e = toSessionEvent({
      type: "system",
      subtype: "model_refusal_fallback",
      timestamp: TS,
      originalModel: "claude-model-a",
      fallbackModel: "claude-model-b",
      apiRefusalCategory: "cyber",
      apiRefusalExplanation: "SECRET-EXPLANATION",
      content: "SECRET-CONTENT",
    } as unknown as RawJsonlMessage);
    expect(e?.kind).toBe("refusal");
    expect(e?.label).toContain("model-a");
    expect(e?.label).toContain("model-b");
    expect(e?.label).toContain("cyber");
    expect(e?.label).not.toContain("SECRET");
  });

  it("ignores successful hooks", () => {
    expect(toSessionEvent(hook({ type: "hook_success", exitCode: 0 }))).toBeNull();
    expect(toSessionEvent(hook({ type: "hook_success" }))).toBeNull();
  });

  it("maps a non-zero exit code to hook-failure", () => {
    const e = toSessionEvent(
      hook({ type: "hook_non_blocking_error", hookName: "PreToolUse:Bash", exitCode: 2 }),
    );
    expect(e?.kind).toBe("hook-failure");
    expect(e?.label).toContain("PreToolUse:Bash");
    expect(e?.label).toContain("2");
  });

  it("maps hook_blocking_error without exitCode to hook-failure", () => {
    expect(toSessionEvent(hook({ type: "hook_blocking_error" }))?.kind).toBe(
      "hook-failure",
    );
  });

  it("never puts stdout/stderr/command in the label", () => {
    const e = toSessionEvent(
      hook({
        type: "hook_blocking_error",
        exitCode: 2,
        stdout: "SECRET-OUT",
        stderr: "SECRET-ERR",
        command: "SECRET-CMD",
      }),
    );
    expect(e?.label).not.toContain("SECRET");
  });

  it("returns null for unrelated records", () => {
    expect(
      toSessionEvent({ type: "user", timestamp: TS } as RawJsonlMessage),
    ).toBeNull();
    expect(
      toSessionEvent({ type: "system", subtype: "other", timestamp: TS } as RawJsonlMessage),
    ).toBeNull();
  });
});

describe("parseDetail events", () => {
  let tempDir: string;
  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "test-events-"));
  });
  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const parse = (records: object[]) => {
    const filePath = path.join(tempDir, `${OWN}.jsonl`);
    fs.writeFileSync(
      filePath,
      records.map((r) => JSON.stringify(r)).join("\n"),
      "utf-8",
    );
    return parseDetail(filePath, OWN, "/proj", "proj");
  };

  const compaction = (ts: string, extra: Record<string, unknown> = {}) => ({
    type: "system",
    subtype: "compact_boundary",
    timestamp: ts,
    compactMetadata: { trigger: "auto", preTokens: 100, postTokens: 10 },
    ...extra,
  });

  it("dedups the same PR to one event at the first timestamp", async () => {
    const d = await parse([
      prLink("2026-01-01T10:00:00Z"),
      prLink("2026-01-01T11:00:00Z"),
      prLink("2026-01-01T12:00:00Z"),
    ]);
    const prs = d.events.filter((e) => e.kind === "pull-request");
    expect(prs).toHaveLength(1);
    expect(prs[0].timestamp).toBe("2026-01-01T10:00:00Z");
  });

  it("sorts events by timestamp", async () => {
    const d = await parse([
      compaction("2026-01-01T12:00:00Z"),
      prLink("2026-01-01T10:00:00Z"),
      compaction("2026-01-01T11:00:00Z"),
    ]);
    expect(d.events.map((e) => e.timestamp)).toEqual([
      "2026-01-01T10:00:00Z",
      "2026-01-01T11:00:00Z",
      "2026-01-01T12:00:00Z",
    ]);
  });

  it("skips lines copied from a parent session", async () => {
    const d = await parse([
      prLink(TS, { sessionId: "parent-0000" }),
      compaction(TS, { sessionId: "parent-0000" }),
    ]);
    expect(d.events).toEqual([]);
  });

  it("keeps lines carrying the own sessionId", async () => {
    const d = await parse([compaction(TS, { sessionId: OWN })]);
    expect(d.events).toHaveLength(1);
  });

  it("returns [] when there are no events", async () => {
    const d = await parse([{ type: "user", timestamp: TS, message: { content: "x" } }]);
    expect(d.events).toEqual([]);
  });

  it("keeps same prNumber in different repositories without prUrl as two events", async () => {
    const pr = (prRepository: string) => ({
      type: "pr-link",
      timestamp: TS,
      prNumber: 7,
      prRepository,
    });
    const d = await parse([pr("o/a"), pr("o/b")]);
    expect(d.events.filter((e) => e.kind === "pull-request")).toHaveLength(2);
  });

  it("dedups pr-links with only prNumber and no repository or url", async () => {
    const pr = { type: "pr-link", timestamp: TS, prNumber: 7 };
    const d = await parse([pr, pr]);
    expect(d.events.filter((e) => e.kind === "pull-request")).toHaveLength(1);
  });
});
