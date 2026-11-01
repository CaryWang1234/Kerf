import { describe, expect, it } from "vitest";
import { commandCounts, summarizeCommands, type CommandRow } from "@/lib/commands/catalog";

function row(patch: Partial<CommandRow>): CommandRow {
  return {
    name: patch.name ?? "cmd",
    label: patch.label ?? patch.name ?? "命令",
    group: "read",
    description: "",
    mutating: false,
    confirm: false,
    needsWorkspace: false,
    aiVisible: false,
    mcp: false,
    endpoint: "",
    async: false,
    ...patch,
  };
}

const ROWS: CommandRow[] = [
  row({ name: "render_model", aiVisible: true, needsWorkspace: true }),
  row({ name: "lookup_fastener", aiVisible: true, mcp: true, endpoint: "POST /api/fasteners/lookup" }),
  row({ name: "render_source", mcp: true, endpoint: "POST /api/render" }),
  row({ name: "slice", endpoint: "POST /api/slice", mutating: true }),
  row({ name: "send_to_printer", aiVisible: true, confirm: true, mutating: true }),
];

describe("命令映射表汇总", () => {
  it("界面独占与 AI 可用是互补的两半", () => {
    const summary = summarizeCommands(ROWS);
    expect(summary.forAi.map((item) => item.name)).toEqual([
      "render_model",
      "lookup_fastener",
      "send_to_printer",
    ]);
    expect(summary.uiOnly.map((item) => item.name)).toEqual(["render_source", "slice"]);
    expect(summary.forAi.length + summary.uiOnly.length).toBe(summary.total);
  });

  it("MCP 与确认门是横跨的分面，不参与互补划分", () => {
    const summary = summarizeCommands(ROWS);
    expect(summary.forMcp.map((item) => item.name)).toEqual(["lookup_fastener", "render_source"]);
    expect(summary.gated.map((item) => item.name)).toEqual(["send_to_printer"]);
  });

  it("计数文案给侧栏用", () => {
    expect(commandCounts(summarizeCommands(ROWS))).toBe("AI 3 · 界面独占 2 · MCP 2 · 需确认 1");
  });
});
