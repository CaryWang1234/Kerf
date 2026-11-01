/**
 * GET /api/commands 的运行时映射表（由 server/bus.py 导出）。
 *
 * 界面用它回答一个问题：这个动作现在只有按钮能做，还是也能交给 AI？
 * 分界不是手写的第二份清单——标记改在总线里，这里读到的结果自动跟着变。
 */

export interface CommandRow {
  name: string;
  label: string;
  group: string;
  description: string;
  mutating: boolean;
  confirm: boolean;
  needsWorkspace: boolean;
  aiVisible: boolean;
  mcp: boolean;
  endpoint: string;
  async: boolean;
}

export interface CommandSummary {
  total: number;
  /** 模型工具清单里的动作 */
  forAi: CommandRow[];
  /** 只有界面按钮能做的动作 */
  uiOnly: CommandRow[];
  /** 导出给外部 agent 的 MCP 工具（与上面两项有交集） */
  forMcp: CommandRow[];
  /** 不可逆、无条件需要用户确认的动作 */
  gated: CommandRow[];
}

export function summarizeCommands(rows: CommandRow[]): CommandSummary {
  return {
    total: rows.length,
    forAi: rows.filter((row) => row.aiVisible),
    uiOnly: rows.filter((row) => !row.aiVisible),
    forMcp: rows.filter((row) => row.mcp),
    gated: rows.filter((row) => row.confirm),
  };
}

export function commandCounts(summary: CommandSummary): string {
  const gated = summary.gated.length ? ` · 需确认 ${summary.gated.length}` : "";
  return `AI ${summary.forAi.length} · 界面独占 ${summary.uiOnly.length} · MCP ${summary.forMcp.length}${gated}`;
}
