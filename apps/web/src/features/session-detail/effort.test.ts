import { describe, it, expect } from "vitest";
import { countByEffort } from "./effort";
import type { RequestRecord } from "@/lib/parsers/types";

function req(id: string, effort?: string): RequestRecord {
  return {
    requestId: id,
    timestamp: "2026-01-01T10:00:00Z",
    model: "claude-opus-4-6",
    source: "main",
    usage: {
      inputTokens: 1,
      outputTokens: 1,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
    },
    ...(effort !== undefined && { effort }),
  } as RequestRecord;
}

describe("countByEffort", () => {
  it("returns [] for empty input", () => {
    expect(countByEffort([])).toEqual([]);
  });

  it("counts per level, most frequent first", () => {
    const out = countByEffort([
      req("1", "low"),
      req("2", "high"),
      req("3", "high"),
      req("4", "medium"),
      req("5", "high"),
      req("6", "medium"),
    ]);
    expect(out).toEqual([
      { effort: "high", count: 3 },
      { effort: "medium", count: 2 },
      { effort: "low", count: 1 },
    ]);
  });

  it("skips requests without effort", () => {
    expect(countByEffort([req("1"), req("2", "high"), req("3")])).toEqual([
      { effort: "high", count: 1 },
    ]);
    expect(countByEffort([req("1"), req("2")])).toEqual([]);
  });
});
