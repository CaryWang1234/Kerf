"use client";

import { useCallback, useEffect, useState } from "react";
import {
  addQueueItem,
  cancelQueueItem,
  getGcodeHistory,
  getQueue,
  removeQueueItem,
  reorderQueue,
  setQueueAutoAdvance,
  startQueueItem,
} from "@/lib/sidecar/client";
import type { GcodeItem, QueueItem, QueueItemStatus } from "@/lib/sidecar/types";

const STATUS_LABELS: Record<QueueItemStatus, string> = {
  waiting: "等待中",
  printing: "打印中",
  completed: "已完成",
  cancelled: "已取消",
  failed: "失败",
};

const KIND_LABELS: Record<QueueItem["kind"], string> = {
  bambu: "BAMBU",
  moonraker: "MOONRAKER",
};

const POLL_MS = 4_000;

/**
 * 打印队列（参考 XplorePrint，裁剪到双打印机桌面规模）：
 * 等待 → 打印 → 完成/取消/失败；等待中可排序，失败可重试。
 * 「自动续打」默认关：开启即授权空闲打印机自动接队首任务（不可逆动作的明示确认）。
 */
export default function QueueCard({ refreshKey }: { refreshKey: string | null }) {
  const [items, setItems] = useState<QueueItem[]>([]);
  const [autoAdvance, setAutoAdvance] = useState(false);
  const [history, setHistory] = useState<GcodeItem[]>([]);
  const [filename, setFilename] = useState("");
  const [kind, setKind] = useState<QueueItem["kind"]>("bambu");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const payload = await getQueue();
      setItems(payload.items ?? []);
      setAutoAdvance(Boolean(payload.autoAdvance));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "读取队列失败");
    }
  }, []);

  useEffect(() => {
    void reload();
    const timer = setInterval(() => void reload(), POLL_MS);
    return () => clearInterval(timer);
  }, [reload]);

  useEffect(() => {
    let cancelled = false;
    getGcodeHistory()
      .then((next) => {
        if (cancelled) return;
        setHistory(next);
        setFilename((current) => current || next[0]?.filename || "");
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [refreshKey]);

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      await reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "队列操作失败");
      await reload();
    } finally {
      setBusy(false);
    }
  }

  /** 上移/下移只在等待中的任务之间交换位置，其他状态条目原地不动 */
  function move(itemId: string, direction: -1 | 1) {
    const waiting = items.filter((item) => item.status === "waiting").map((item) => item.id);
    const index = waiting.indexOf(itemId);
    const neighbor = waiting[index + direction];
    if (neighbor === undefined) return;
    const order = items.map((item) =>
      item.id === itemId ? neighbor : item.id === neighbor ? itemId : item.id,
    );
    void run(() => reorderQueue(order));
  }

  const waitingIds = items.filter((item) => item.status === "waiting").map((item) => item.id);
  const activeCount = items.filter((item) => item.status === "waiting" || item.status === "printing").length;
  const selectClass =
    "kerf-mono h-7 min-w-0 flex-1 appearance-none rounded-kerf-sm border border-kerf-line bg-kerf-bg px-1.5 text-[10px] text-kerf-fg outline-none transition focus:border-kerf-line-strong disabled:opacity-50";
  const buttonClass =
    "kerf-mono shrink-0 rounded-kerf-sm border border-kerf-line px-1.5 py-0.5 text-[9px] text-kerf-muted transition duration-[140ms] hover:border-kerf-line-strong hover:bg-kerf-hover hover:text-kerf-fg active:scale-[.97] active:duration-[90ms] disabled:opacity-35";

  return (
    <section className="overflow-hidden rounded-kerf-2xl border border-kerf-line bg-kerf-card">
      <div className="flex h-10 items-center justify-between border-b border-kerf-line px-3.5">
        <span className="text-[12px] font-medium text-kerf-fg">打印队列</span>
        <div className="flex items-center gap-2">
          <span className="kerf-mono text-[9px] tracking-[0.12em] text-kerf-faint">
            {activeCount ? `${activeCount} 单待打` : "空闲"}
          </span>
          <label
            className="flex cursor-pointer items-center gap-1 text-[9px] text-kerf-muted"
            title="开启后，空闲打印机会自动开始队首任务；打印不可逆，开启即授权"
          >
            <input
              type="checkbox"
              checked={autoAdvance}
              disabled={busy}
              onChange={(event) => {
                // 乐观翻转：受控 checkbox 等异步落库再回填的话，点击瞬间会被 React 打回
                const next = event.target.checked;
                setAutoAdvance(next);
                void run(() => setQueueAutoAdvance(next));
              }}
              className="h-3 w-3 accent-kerf-accent"
            />
            自动续打
          </label>
        </div>
      </div>

      <div className="flex items-center gap-1.5 border-b border-kerf-line/70 px-3.5 py-2">
        <select
          value={filename}
          onChange={(event) => setFilename(event.target.value)}
          disabled={busy || history.length === 0}
          className={selectClass}
          aria-label="选择 G-code"
        >
          {history.length === 0 ? <option value="">暂无产物，先切片</option> : null}
          {history.map((item) => (
            <option key={item.filename} value={item.filename}>
              {item.filename}
            </option>
          ))}
        </select>
        <select
          value={kind}
          onChange={(event) => setKind(event.target.value as QueueItem["kind"])}
          disabled={busy}
          className={`${selectClass} max-w-[104px] flex-none`}
          aria-label="选择打印机"
        >
          <option value="bambu">Bambu</option>
          <option value="moonraker">Moonraker</option>
        </select>
        <button
          type="button"
          disabled={busy || !filename}
          onClick={() => void run(() => addQueueItem(kind, filename))}
          className={`${buttonClass} px-2 py-1 text-[10px]`}
        >
          加入队列
        </button>
      </div>

      {items.length === 0 ? (
        <p className="px-3.5 py-3 text-[10px] leading-4 text-kerf-faint">
          队列是空的。切片后把产物加进来，按顺序发上打印机。
        </p>
      ) : (
        <ul className="divide-y divide-kerf-line/70">
          {items.map((item) => {
            const waitingIndex = waitingIds.indexOf(item.id);
            return (
              <li key={item.id} className="px-3.5 py-2">
                <div className="flex items-center gap-2">
                  <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                      item.status === "printing"
                        ? "bg-kerf-sun"
                        : item.status === "failed"
                          ? "bg-kerf-danger"
                          : item.status === "waiting"
                            ? "bg-kerf-fg"
                            : "bg-kerf-faint"
                    }`}
                  />
                  <span className="kerf-mono min-w-0 flex-1 truncate text-[10px] text-kerf-fg" title={item.filename}>
                    {item.filename}
                  </span>
                  <span className="kerf-mono shrink-0 text-[8px] tracking-[0.08em] text-kerf-faint">
                    {KIND_LABELS[item.kind]}
                  </span>
                  <span className="kerf-mono shrink-0 text-[9px] text-kerf-muted">
                    {STATUS_LABELS[item.status]}
                  </span>
                </div>
                <div className="mt-1 flex items-center gap-1 pl-3.5">
                  {item.status === "waiting" ? (
                    <>
                      <button
                        type="button"
                        className={buttonClass}
                        disabled={busy || waitingIndex <= 0}
                        onClick={() => move(item.id, -1)}
                        aria-label={`上移 ${item.filename}`}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className={buttonClass}
                        disabled={busy || waitingIndex < 0 || waitingIndex >= waitingIds.length - 1}
                        onClick={() => move(item.id, 1)}
                        aria-label={`下移 ${item.filename}`}
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        className={buttonClass}
                        disabled={busy}
                        onClick={() => void run(() => startQueueItem(item.id))}
                      >
                        开始
                      </button>
                    </>
                  ) : null}
                  {item.status === "failed" ? (
                    <button
                      type="button"
                      className={buttonClass}
                      disabled={busy}
                      onClick={() => void run(() => startQueueItem(item.id))}
                    >
                      重试
                    </button>
                  ) : null}
                  {item.status === "printing" ? (
                    <button
                      type="button"
                      className={buttonClass}
                      disabled={busy}
                      onClick={() => void run(() => cancelQueueItem(item.id))}
                    >
                      取消打印
                    </button>
                  ) : null}
                  {item.status !== "printing" ? (
                    <button
                      type="button"
                      className={buttonClass}
                      disabled={busy}
                      onClick={() => void run(() => removeQueueItem(item.id))}
                    >
                      移除
                    </button>
                  ) : null}
                  {item.error ? (
                    <span className="kerf-mono min-w-0 truncate text-[9px] text-kerf-danger" title={item.error}>
                      {item.error}
                    </span>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {error ? (
        <p className="border-t border-kerf-line/70 px-3.5 py-2 text-[10px] text-kerf-danger">{error}</p>
      ) : null}
    </section>
  );
}