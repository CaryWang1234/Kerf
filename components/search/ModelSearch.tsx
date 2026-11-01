"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import AskAiButton from "@/components/ai/AskAiButton";
import { IconClose, IconSearch } from "@/components/shell/icons";
import { searchModels } from "@/lib/sidecar/client";
import { SidecarError } from "@/lib/sidecar/client";
import type { SearchModelResult } from "@/lib/sidecar/types";

const SOURCE_LABELS: Record<string, string> = {
  fasteners: "标准件库",
  history: "历史项目",
  printables: "Printables",
  thingiverse: "Thingiverse",
  makerworld: "MakerWorld",
};

export interface ModelSearchProps {
  open: boolean;
  onClose: () => void;
  /** 标准件命中：调用方把它嵌入 bom() 源码；不传则标准件只展示不可插入 */
  onInsertFastener?: (result: SearchModelResult) => void;
  /** 模型命中：调用方下载并创建 Instance */
  onImportModel: (result: SearchModelResult) => void;
  /** 历史项目命中：调用方载入 SCAD 源码 */
  onLoadHistory?: (result: SearchModelResult) => void;
}

export default function ModelSearch({
  open,
  onClose,
  onInsertFastener,
  onImportModel,
  onLoadHistory,
}: ModelSearchProps) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchModelResult[]>([]);
  const [sourceErrors, setSourceErrors] = useState<string[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  /** 拖拽进行中：浮层放行 pointer-events，让 drop 落到下层视口 */
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    if (open) {
      inputRef.current?.focus();
      setError(null);
      setDragging(false);
    }
  }, [open]);

  const runSearch = useCallback(async (term: string) => {
    setSearching(true);
    setError(null);
    try {
      const payload = await searchModels({ query: term });
      setResults(payload.results);
      const problems = payload.sources
        .filter((source) => !source.ok)
        .map((source) => `${SOURCE_LABELS[source.id] ?? source.id}：${source.error}`);
      setSourceErrors(problems);
    } catch (cause) {
      setError(cause instanceof SidecarError ? cause.message : "搜索失败");
      setResults([]);
      setSourceErrors([]);
    } finally {
      setSearching(false);
    }
  }, []);

  const handleQueryChange = useCallback(
    (next: string) => {
      setQuery(next);
      if (timerRef.current) window.clearTimeout(timerRef.current);
      if (!next.trim()) {
        setResults([]);
        setSourceErrors([]);
        return;
      }
      timerRef.current = window.setTimeout(() => {
        void runSearch(next.trim());
      }, 320);
    },
    [runSearch],
  );

  useEffect(
    () => () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    },
    [],
  );

  const handlePick = useCallback(
    (result: SearchModelResult) => {
      if (result.kind === "notice") return;
      if (result.kind === "fastener") {
        if (!onInsertFastener) return;
        onInsertFastener(result);
        onClose();
        return;
      }
      if (result.kind === "history") {
        if (onLoadHistory) {
          onLoadHistory(result);
          onClose();
        }
        return;
      }
      setBusyId(result.id);
      onImportModel(result);
    },
    [onClose, onImportModel, onInsertFastener, onLoadHistory],
  );

  const handleDragStart = useCallback((event: DragEvent, result: SearchModelResult) => {
    event.dataTransfer.setData("application/x-kerf-search", JSON.stringify(result));
    event.dataTransfer.effectAllowed = "copy";
    setDragging(true);
  }, []);

  const handleDragEnd = useCallback(() => setDragging(false), []);

  const visibleResults = useMemo(() => results.filter((item) => item.kind !== "notice"), [results]);
  const notices = useMemo(() => results.filter((item) => item.kind === "notice"), [results]);

  if (!open) return null;

  return (
    <div
      className={`fixed inset-0 z-50 flex items-start justify-center bg-black/40 px-4 pt-[10vh] backdrop-blur-sm transition-opacity ${
        dragging ? "pointer-events-none opacity-20" : "opacity-100"
      }`}
      onClick={onClose}
    >
      <div
        className="flex max-h-[72vh] w-full max-w-2xl flex-col overflow-hidden rounded-kerf-2xl border border-kerf-line bg-kerf-card/90 backdrop-blur-xl shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex h-12 shrink-0 items-center gap-2.5 border-b border-kerf-line px-4">
          <IconSearch className="h-4 w-4 shrink-0 text-kerf-faint" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => handleQueryChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") onClose();
            }}
            placeholder="搜索模型、标准件或历史项目，例如 M3 沉头螺丝"
            className="h-full flex-1 bg-transparent text-sm text-kerf-fg outline-none placeholder:text-kerf-faint"
          />
          {searching ? (
            <span className="kerf-mono text-[10px] text-kerf-muted">搜索中…</span>
          ) : null}
          {query.trim() ? (
            <AskAiButton
              label="让 AI 帮我选"
              prompt={`我在找「${query.trim()}」${visibleResults.length ? `，界面里已经有 ${visibleResults.length} 个候选` : ""}。用 search_models 自己搜一遍，按尺寸是否合用、能不能直接打印、要不要改来帮我挑，说明理由；标准件用 lookup_fastener 核对尺寸后写进 bom()，没有把握的料号不要编。`}
            />
          ) : null}
          <button
            type="button"
            onClick={onClose}
            className="rounded-kerf-sm p-1 text-kerf-faint hover:bg-kerf-alt hover:text-kerf-fg"
            title="关闭"
          >
            <IconClose className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {error ? <p className="px-4 py-3 text-xs text-kerf-danger">{error}</p> : null}
          {sourceErrors.map((message) => (
            <p key={message} className="border-b border-kerf-line/60 px-4 py-2 text-[11px] text-kerf-muted">
              {message}
            </p>
          ))}
          {!query.trim() ? (
            <p className="px-4 py-6 text-center text-xs text-kerf-muted">
              输入关键词搜索本地标准件库、历史项目与 Printables / Thingiverse / MakerWorld。
            </p>
          ) : null}
          {notices.map((item) => (
            <p
              key={`notice:${item.source}`}
              className="border-b border-kerf-line/60 px-4 py-2 text-[11px] text-kerf-muted"
            >
              {item.title}
              {typeof item.meta.hint === "string" && item.meta.hint ? `：${item.meta.hint}` : ""}
            </p>
          ))}
          {query.trim() && !searching && visibleResults.length === 0 && !error ? (
            <p className="px-4 py-6 text-center text-xs text-kerf-muted">没有匹配的结果</p>
          ) : null}
          <ul>
            {visibleResults.map((result) => (
                <li
                  key={`${result.source}:${result.id}`}
                  draggable={busyId !== result.id}
                  onDragStart={(event) => handleDragStart(event, result)}
                  onDragEnd={handleDragEnd}
                  onDoubleClick={() => handlePick(result)}
                  className="flex cursor-grab items-center gap-3 border-b border-kerf-line/60 px-4 py-2.5 hover:bg-kerf-alt active:cursor-grabbing"
                >
                  {result.thumbUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={result.thumbUrl}
                      alt=""
                      className="h-10 w-10 shrink-0 rounded-kerf-sm border border-kerf-line object-cover"
                      onError={(event) => {
                        event.currentTarget.style.display = "none";
                      }}
                    />
                  ) : (
                    <span className="kerf-mono flex h-10 w-10 shrink-0 items-center justify-center rounded-kerf-sm border border-kerf-line text-[9px] text-kerf-faint">
                      {result.kind === "fastener" ? "STD" : result.kind === "history" ? "HIS" : "3D"}
                    </span>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-medium text-kerf-fg">{result.title}</p>
                    <p className="kerf-mono mt-0.5 truncate text-[10px] text-kerf-faint">
                      {SOURCE_LABELS[result.source] ?? result.source}
                      {result.author ? ` · ${result.author}` : ""}
                      {result.kind === "fastener" && result.meta.standard
                        ? ` · ${String(result.meta.standard)}`
                        : ""}
                    </p>
                  </div>
                  {result.kind !== "fastener" || onInsertFastener ? (
                    <button
                      type="button"
                      disabled={busyId === result.id}
                      onClick={() => handlePick(result)}
                      className="kerf-mono shrink-0 rounded-full border border-kerf-line px-2.5 py-1 text-[10px] text-kerf-muted hover:border-kerf-fg hover:text-kerf-fg disabled:opacity-50"
                    >
                      {busyId === result.id
                        ? "下载中…"
                        : result.kind === "fastener"
                          ? "嵌入 BOM"
                          : result.kind === "history"
                            ? "载入"
                            : "导入"}
                    </button>
                  ) : null}
                </li>
            ))}
          </ul>
        </div>

        <div className="kerf-mono flex h-9 shrink-0 items-center border-t border-kerf-line px-4 text-[9px] tracking-[0.14em] text-kerf-faint">
          <span>DRAG TO VIEWPORT · DBLCLICK TO INSERT</span>
        </div>
      </div>
    </div>
  );
}
