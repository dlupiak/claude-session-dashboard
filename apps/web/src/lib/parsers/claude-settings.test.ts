import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { readAutoCompactWindow } from "./claude-settings";

describe("readAutoCompactWindow", () => {
  let tempDir: string;
  let settingsPath: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "test-settings-"));
    settingsPath = path.join(tempDir, "settings.json");
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const write = (content: unknown) =>
    fs.writeFileSync(
      settingsPath,
      typeof content === "string" ? content : JSON.stringify(content),
    );
  const withWindow = (value: unknown) => ({
    modelSettings: { "claude-opus-4-6": { autoCompactWindow: value } },
  });

  it("reads the exact model id", async () => {
    write(withWindow(400000));
    expect(await readAutoCompactWindow("claude-opus-4-6", settingsPath)).toBe(
      400000,
    );
  });

  it("normalises a dated id with a [1m] suffix", async () => {
    write(withWindow(500000));
    expect(
      await readAutoCompactWindow("claude-opus-4-6-20260101[1m]", settingsPath),
    ).toBe(500000);
  });

  it("returns undefined for a missing model", async () => {
    write(withWindow(400000));
    expect(
      await readAutoCompactWindow("claude-sonnet-4-6", settingsPath),
    ).toBeUndefined();
  });

  it("returns undefined for a missing file", async () => {
    expect(
      await readAutoCompactWindow("claude-opus-4-6", settingsPath),
    ).toBeUndefined();
  });

  it("returns undefined for invalid JSON", async () => {
    write("{not json");
    expect(
      await readAutoCompactWindow("claude-opus-4-6", settingsPath),
    ).toBeUndefined();
  });

  it.each([[0], [-5], ["400000"]])("rejects value %j", async (value) => {
    write(withWindow(value));
    expect(
      await readAutoCompactWindow("claude-opus-4-6", settingsPath),
    ).toBeUndefined();
  });
});
