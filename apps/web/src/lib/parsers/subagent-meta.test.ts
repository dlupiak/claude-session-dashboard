import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { parseDetail } from "./session-parser";
import { readSubagentMeta } from "./subagent-discovery";

const OWN = "own-0000";

function dispatch(withAgentId: string | null): string[] {
  return [
    JSON.stringify({
      type: "assistant",
      timestamp: "2026-01-01T10:00:00Z",
      message: {
        model: "claude-opus-4-6",
        content: [
          {
            type: "tool_use",
            name: "Agent",
            id: "toolu_9",
            input: { subagent_type: "x", description: "d" },
          },
        ],
      },
    }),
    JSON.stringify({
      type: "user",
      timestamp: "2026-01-01T10:01:00Z",
      ...(withAgentId && { toolUseResult: { agentId: withAgentId } }),
      message: {
        content: [{ type: "tool_result", tool_use_id: "toolu_9", content: "done" }],
      },
    }),
  ];
}

const mainNoDispatch = [
  JSON.stringify({
    type: "assistant",
    timestamp: "2026-01-01T10:00:00Z",
    message: { model: "claude-opus-4-6", content: [{ type: "text", text: "hi" }] },
  }),
];

const subLines = [1, 2].map((i) =>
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

describe("subagent meta", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "test-subagent-meta-"));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const subDir = () => path.join(tempDir, OWN, "subagents");

  function writeSub(agentId: string, meta?: string) {
    fs.mkdirSync(subDir(), { recursive: true });
    fs.writeFileSync(path.join(subDir(), `agent-${agentId}.jsonl`), subLines.join("\n"), "utf-8");
    if (meta !== undefined) {
      fs.writeFileSync(path.join(subDir(), `agent-${agentId}.meta.json`), meta, "utf-8");
    }
    return path.join(subDir(), `agent-${agentId}.jsonl`);
  }

  function writeMain(lines: string[]): string {
    const filePath = path.join(tempDir, `${OWN}.jsonl`);
    fs.writeFileSync(filePath, lines.join("\n"), "utf-8");
    return filePath;
  }

  const parse = (filePath: string) => parseDetail(filePath, OWN, "/proj", "proj");

  describe("readSubagentMeta", () => {
    it("reads a valid meta file", async () => {
      const p = writeSub("a", JSON.stringify({ agentType: "Explore", description: "look", toolUseId: "toolu_1" }));
      expect(await readSubagentMeta(p)).toEqual({ agentType: "Explore", description: "look", toolUseId: "toolu_1" });
    });

    it("returns null when the meta file is missing", async () => {
      expect(await readSubagentMeta(writeSub("a"))).toBeNull();
    });

    it("returns null for invalid JSON", async () => {
      expect(await readSubagentMeta(writeSub("a", "{not json"))).toBeNull();
    });

    it.each(["[]", '["x"]', '"str"', "42", "null"])("returns null for non-object %s", async (body) => {
      expect(await readSubagentMeta(writeSub("a", body))).toBeNull();
    });

    it("drops non-string fields", async () => {
      const p = writeSub("a", JSON.stringify({ agentType: 5, description: { x: 1 }, toolUseId: "toolu_2" }));
      expect(await readSubagentMeta(p)).toEqual({
        agentType: undefined,
        description: undefined,
        toolUseId: "toolu_2",
      });
    });
  });

  describe("parseDetail", () => {
    it("names an orphan subagent from its meta", async () => {
      writeSub("orph", JSON.stringify({ agentType: "Explore", description: "scan repo" }));
      const detail = await parse(writeMain(mainNoDispatch));
      expect(detail.agents).toHaveLength(1);
      expect(detail.agents[0].agentId).toBe("orph");
      expect(detail.agents[0].subagentType).toBe("Explore");
      expect(detail.agents[0].description).toBe("scan repo");
    });

    it("falls back to unknown/empty for an orphan without meta", async () => {
      writeSub("orph");
      const detail = await parse(writeMain(mainNoDispatch));
      expect(detail.agents).toHaveLength(1);
      expect(detail.agents[0].subagentType).toBe("unknown");
      expect(detail.agents[0].description).toBe("");
    });

    it("links a dispatch lacking agentId via meta.toolUseId without adding an orphan", async () => {
      writeSub("linked", JSON.stringify({ agentType: "Explore", toolUseId: "toolu_9" }));
      const detail = await parse(writeMain(dispatch(null)));
      expect(detail.agents).toHaveLength(1);
      expect(detail.agents[0].toolUseId).toBe("toolu_9");
      expect(detail.agents[0].agentId).toBe("linked");
      expect(detail.agents[0].subagentType).toBe("x");
      expect(detail.agents[0].tokens?.inputTokens).toBe(20);
      expect(detail.agents[0].tokens?.outputTokens).toBe(10);
    });

    it("does not overwrite an existing agentId link with a meta pointing elsewhere", async () => {
      writeSub("real");
      writeSub("other", JSON.stringify({ toolUseId: "toolu_9" }));
      // 'real' is linked via tool_result; 'other' claims toolu_9 in meta
      const detail = await parse(writeMain(dispatch("real")));
      const dispatched = detail.agents.find((a) => a.toolUseId === "toolu_9");
      expect(dispatched?.agentId).toBe("real");
      expect(detail.agents.filter((a) => a.agentId === "other")).toHaveLength(1);
      expect(detail.agents.find((a) => a.agentId === "other")?.toolUseId).toBe("orphan-other");
    });
  });
});
