"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import AskAiButton from "@/components/ai/AskAiButton";
import {
  assemblyPrintableItems,
} from "@/lib/bom/rows";
import { downloadBomExport, generateBom, saveHistory } from "@/lib/sidecar/client";
import type { BomRow } from "@/lib/sidecar/types";
import type { Assembly } from "@/lib/ir/types";

export interface BomPanelProps {
  assembly: Assembly | null;
  /** 最近一次渲染的 bomItems（bom() 宏回显） */
  purchasedItems: { name: string; qty: number }[];
  /** 渲染进行中 = 数据未定稿，禁止导出 */
  dirty: boolean;
  modelName: string;
  source: string;
  /** 导出 PDF：由页面负责带缩略图打开打印视图 */
  onExportPdf: (rows: BomRow[]) => void;
  /** 行号上抛：页面用于爆炸图序号与 PDF 导出 */
  onRowsChange?: (rows: BomRow[]) => void;
}

export default function BomPanel({
  assembly,
  purchasedItems,
  dirty,
  modelName,
  source,
  onExportPdf,
  onRowsChange,
}: BomPanelProps) {
  const [rows, setRows] = useState<BomRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const sequence = useRef(0);

  const parts = useMemo(
    () => (assembly ? assemblyPrintableItems(assembly) : []),
    [assembly],
  );
  const partsKey = useMemo(() => JSON.stringify(parts), [parts]);
  const purchasedKey = useMemo(() => JSON.stringify(purchasedItems), [purchasedItems]);

  useEffect(() => {
    const current = ++sequence.current;
    generateBom({ parts: JSON.parse(partsKey), purchased: JSON.parse(purchasedKey) })
      .then((payload) => {
        if (current !== sequence.current) return;
        if (payload.ok && payload.rows) {
          setRows(payload.rows);
          setError(null);
          onRowsChange?.(payload.rows);
        } else {
          setError(payload.error ?? "BOM 生成失败");
        }
      })
      .catch((cause: unknown) => {
        if (current !== sequence.current) return;
        setError(cause instanceof Error ? cause.message : "BOM 生成失败");
      });
  }, [partsKey, purchasedKey]);

  const handleExport = useCallback(
    async (format: "csv" | "xlsx") => {
      if (dirty || rows.length === 0) return;
      setError(null);
      try {
        await downloadBomExport({
          format,
          rows: rows.map((row) => ({ ...row, kind: row.kind })),
          title: modelName,
        });
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "导出失败");
      }
    },
    [dirty, modelName, rows],
  );

  const handleSaveVersion = useCallback(async () => {
    if (!source.trim()) return;
    setSaving(true);
    setNotice(null);
    try {
      const payload = await saveHistory({ name: modelName, source });
      setNotice(payload.ok ? `已保存版本：${payload.name}` : (payload.error ?? "保存失败"));
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }, [modelName, source]);

  const printRows = rows.filter((row) => row.kind === "print");
  const purchaseRows = rows.filter((row) => row.kind === "purchase");
  const exportsDisabled = dirty || rows.length === 0;

  return (
    <div className="border-t border-kerf-line">
      <div className="flex h-10 items-center justify-between border-b border-kerf-line px-3.5">
        <span className="text-[12px] font-medium text-kerf-fg">BOM</span>
        <div className="flex items-center gap-1.5">
          {dirty ? (
            <span className="kerf-mono text-[9px] tracking-[0.14em] text-kerf-muted">渲染中…</span>
          ) : (
            <span className="kerf-mono text-[9px] text-kerf-faint">{rows.length} 行</span>
          )}
        </div>
      </div>

      <div className="divide-y divide-kerf-line/70">
        <BomSection label="需打印" rows={printRows} emptyText={assembly ? "没有可打印零件" : "等待装配"} />
        <BomSection
          label="需采购"
          rows={purchaseRows}
          emptyText="源码里没有 bom() 项"
          action={
            purchaseRows.length > 0 ? (
              <AskAiButton
                label="让 AI 找替代件"
                prompt={`BOM 里这些件要外购：${purchaseRows
                  .map((row) => `${row.name}×${row.qty}`)
                  .join("、")}。用 search_models 找能替代的现成件，标准件用 lookup_fastener 核对尺寸后写进 bom() 宏；说明每个候选与原件是否等价（尺寸、材质、强度），没有把握就直说。`}
              />
            ) : null
          }
        />
      </div>

      {error ? <p className="px-3.5 py-2 text-[11px] text-kerf-danger">{error}</p> : null}
      {notice ? <p className="px-3.5 py-2 text-[11px] text-kerf-muted">{notice}</p> : null}

      <div className="flex flex-wrap gap-1.5 border-t border-kerf-line/70 px-3.5 py-2.5">
        <BomActionButton disabled={exportsDisabled} onClick={() => void handleExport("csv")}>
          CSV
        </BomActionButton>
        <BomActionButton disabled={exportsDisabled} onClick={() => void handleExport("xlsx")}>
          XLSX
        </BomActionButton>
        <BomActionButton disabled={exportsDisabled} onClick={() => onExportPdf(rows)}>
          PDF
        </BomActionButton>
        <BomActionButton disabled={dirty || !source.trim() || saving} onClick={() => void handleSaveVersion()}>
          保存版本
        </BomActionButton>
      </div>
      {dirty ? (
        <p className="px-3.5 pb-2.5 text-[10px] leading-4 text-kerf-faint">
          渲染进行中，BOM 数据未定稿；结束后自动更新。
        </p>
      ) : null}
    </div>
  );
}

function BomSection({
  label,
  rows,
  emptyText,
  action,
}: {
  label: string;
  rows: BomRow[];
  emptyText: string;
  action?: ReactNode;
}) {
  return (
    <div className="px-3.5 py-2">
      <div className="flex items-center justify-between gap-2">
        <p className="kerf-mono text-[9px] tracking-[0.14em] text-kerf-faint">
          {label} · {rows.length}
        </p>
        {action ?? null}
      </div>
      {rows.length === 0 ? (
        <p className="mt-1 text-[10px] text-kerf-faint">{emptyText}</p>
      ) : (
        <ul className="mt-1 space-y-0.5">
          {rows.map((row) => (
            <li key={`${row.kind}:${row.name}`} className="flex items-baseline gap-2 text-[11px]">
              <span className="kerf-mono w-5 shrink-0 text-right text-kerf-faint">{row.no}</span>
              <span className="min-w-0 flex-1 truncate text-kerf-fg">{row.name}</span>
              <span className="kerf-mono shrink-0 text-kerf-muted">×{row.qty}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function BomActionButton({
  children,
  disabled,
  onClick,
}: {
  children: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="kerf-mono rounded-full border border-kerf-line px-2.5 py-1 text-[10px] text-kerf-muted transition hover:border-kerf-fg hover:text-kerf-fg disabled:cursor-not-allowed disabled:opacity-40"
    >
      {children}
    </button>
  );
}
