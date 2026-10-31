"use client";

import { useState } from "react";
import type { AiToolCall } from "@/lib/ai/types";

const STATUS: Record<string, { label: string; className: string; dot: string }> = {
  pending: {
    label: "待审批",
    className: "border-kerf-warn/40 bg-kerf-warn/10 text-kerf-warn",
    dot: "bg-kerf-warn",
  },
  running: {
    label: "执行中",
    className: "border-kerf-accent/40 bg-kerf-accent-soft text-kerf-accent",
    dot: "bg-kerf-accent animate-pulse",
  },
  ok: {
    label: "完成",
    className: "border-kerf-ok/40 bg-kerf-ok/10 text-kerf-ok",
    dot: "bg-kerf-ok",
  },
  error: {
    label: "失败",
    className: "border-kerf-danger/40 bg-kerf-danger/10 text-kerf-danger",
    dot: "bg-kerf-danger",
  },
  denied: {
    label: "已拒绝",
    className: "border-kerf-line bg-kerf-hover text-kerf-muted",
    dot: "bg-kerf-faint",
  },
  cancelled: {
    label: "已取消",
    className: "border-kerf-line bg-kerf-hover text-kerf-muted",
    dot: "bg-kerf-faint",
  },
};

function pretty(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    const text = JSON.stringify(value, null, 2);
    return text.length > 4000 ? `${text.slice(0, 4000)}\n… 已截断` : text;
  } catch {
    return String(value);
  }
}

function CodeBlock({ label, value }: { label: string; value: unknown }) {
  if (value === undefined || value === null || value === "") return null;
  return (
    <div>
      <p className="kerf-mono mb-1 text-[9px] uppercase tracking-[0.14em] text-kerf-faint">{label}</p>
      <pre className="kerf-mono max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-kerf-sm bg-kerf-alt px-2.5 py-2 text-[10px] leading-4 text-kerf-muted">
        {pretty(value)}
      </pre>
    </div>
  );
}

export default function ToolCallCard({
  call,
  onApproval,
}: {
  call: AiToolCall;
  onApproval?: (decision: "approve" | "deny") => void;
}) {
  const [open, setOpen] = useState(call.status === "error" || call.status === "pending");
  const status = STATUS[call.status] ?? STATUS.running;
  const summary = call.summary ?? call.argumentError ?? "";

  return (
    <section className="overflow-hidden rounded-kerf-md border border-kerf-line bg-kerf-card">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex min-h-10 w-full items-center gap-2.5 px-3 py-2 text-left transition hover:bg-kerf-hover"
      >
        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${status.dot}`} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[12px] font-medium text-kerf-fg">
            {call.label ?? call.name}
          </span>
          {summary ? (
            <span className="kerf-mono block truncate text-[10px] text-kerf-muted">{summary}</span>
          ) : null}
        </span>
        <span
          className={`kerf-mono shrink-0 rounded-full border px-2 py-0.5 text-[9px] ${status.className}`}
        >
          {status.label}
        </span>
        <span
          aria-hidden
          className={`kerf-mono text-[10px] text-kerf-faint transition-transform ${open ? "rotate-90" : ""}`}
        >
          ›
        </span>
      </button>

      {call.status === "pending" && onApproval ? (
        <div className="flex gap-2 border-t border-kerf-line px-3 py-2">
          <button
            type="button"
            onClick={() => onApproval("approve")}
            className="kerf-mono h-7 rounded-full bg-kerf-accent px-3 text-[10px] text-kerf-accent-fg transition hover:opacity-85"
          >
            允许执行
          </button>
          <button
            type="button"
            onClick={() => onApproval("deny")}
            className="kerf-mono h-7 rounded-full border border-kerf-line px-3 text-[10px] text-kerf-muted transition hover:border-kerf-danger hover:text-kerf-danger"
          >
            拒绝
          </button>
        </div>
      ) : null}

      {open ? (
        <div className="space-y-2 border-t border-kerf-line px-3 py-2.5">
          {call.argumentError ? (
            <p className="text-[11px] leading-5 text-kerf-danger">{call.argumentError}</p>
          ) : null}
          <CodeBlock label="参数" value={call.arguments ?? call.argumentsRaw} />
          <CodeBlock label="结果" value={call.result} />
        </div>
      ) : null}
    </section>
  );
}
