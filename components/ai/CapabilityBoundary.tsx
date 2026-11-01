"use client";

import { useEffect, useMemo, useState } from "react";
import { getCommands } from "@/lib/ai/client";
import { commandCounts, summarizeCommands, type CommandRow } from "@/lib/commands/catalog";

function Group({ title, rows, muted }: { title: string; rows: CommandRow[]; muted?: boolean }) {
  if (rows.length === 0) return null;
  return (
    <div className={muted ? "mt-2" : "mt-2.5"}>
      <p className="kerf-mono text-[9px] tracking-[0.14em] text-kerf-faint">{title}</p>
      <p className="mt-1 text-[10px] leading-4 text-kerf-muted">
        {rows.map((row) => row.label).join("、")}
      </p>
    </div>
  );
}

/**
 * 本地/AI 能力分界：一眼看清哪些动作 AI 能做、哪些只有界面按钮能做。
 * 数据取自 sidecar 的运行时映射表，所以这里不维护第二份清单。
 */
export default function CapabilityBoundary() {
  const [rows, setRows] = useState<CommandRow[] | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getCommands()
      .then((result) => {
        if (!cancelled) setRows(result);
      })
      .catch(() => {
        if (!cancelled) setRows(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const summary = useMemo(
    () => (rows && rows.length > 0 ? summarizeCommands(rows) : null),
    [rows],
  );

  if (!summary) return null;

  return (
    <div className="kerf-mono mt-2 border-t border-kerf-line/70 pt-2">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        title="界面按钮、AI 工具与对外 MCP 各自能做哪些动作（sidecar 运行时映射表）"
        className="flex w-full items-center gap-1.5 text-left"
      >
        <span className="shrink-0 tracking-[0.14em] text-[9px] text-kerf-faint">能力分界</span>
        <span className="min-w-0 flex-1 truncate text-[9px] text-kerf-muted">
          {commandCounts(summary)}
        </span>
        <span className="shrink-0 text-[9px] text-kerf-faint">{open ? "收起" : "展开"}</span>
      </button>
      {open ? (
        <div className="pb-1">
          <Group title={`AI 可做（${summary.forAi.length}）`} rows={summary.forAi} muted />
          <Group title={`只有界面按钮能做（${summary.uiOnly.length}）`} rows={summary.uiOnly} />
          <Group title={`对外 MCP 工具（${summary.forMcp.length}）`} rows={summary.forMcp} />
          {summary.gated.length > 0 ? (
            <p className="mt-2.5 text-[10px] leading-4 text-kerf-danger">
              不可逆、必须你确认：{summary.gated.map((row) => row.label).join("、")}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
