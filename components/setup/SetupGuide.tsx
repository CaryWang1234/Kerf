"use client";

import { useCallback, useEffect, useState } from "react";
import { getSetup } from "@/lib/sidecar/client";
import type { SetupInfo } from "@/lib/sidecar/types";

function Dot({ ok }: { ok: boolean }) {
  return (
    <span
      className={`h-1.5 w-1.5 shrink-0 rounded-full ${ok ? "bg-kerf-accent" : "bg-kerf-faint"}`}
    />
  );
}

function Row({
  title,
  ok,
  children,
}: {
  title: string;
  ok: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-kerf-lg border border-kerf-line bg-kerf-alt/40 p-3">
      <div className="flex items-center gap-2">
        <Dot ok={ok} />
        <span className="text-[12px] font-medium text-kerf-fg">{title}</span>
        <span className="kerf-mono ml-auto text-[9px] text-kerf-faint">
          {ok ? "已就绪" : "待配置"}
        </span>
      </div>
      <div className="mt-1.5 space-y-1 text-[11px] leading-5 text-kerf-muted">{children}</div>
    </div>
  );
}

export default function SetupGuide({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [info, setInfo] = useState<SetupInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      setInfo(await getSetup());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "读取配置失败");
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (open && !info) void refresh();
  }, [open, info, refresh]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/55 p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="配置向导"
        className="max-h-[82vh] w-full max-w-[620px] overflow-y-auto rounded-kerf-2xl border border-kerf-line bg-kerf-card p-5 shadow-2xl"
      >
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-[14px] font-semibold text-kerf-fg">配置向导</p>
            <p className="mt-0.5 text-[10px] leading-4 text-kerf-faint">
              只读检测，不会回显令牌；改的是环境变量，改完重启 Kerf 再检测。
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => void refresh()}
              disabled={busy}
              className="kerf-mono rounded-kerf-sm border border-kerf-line px-2.5 py-1 text-[10px] text-kerf-muted transition hover:bg-kerf-hover hover:text-kerf-fg disabled:opacity-35"
            >
              {busy ? "检测中…" : "重新检测"}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭配置向导"
              className="flex h-7 w-7 items-center justify-center rounded-kerf-sm text-[14px] text-kerf-muted transition hover:bg-kerf-hover hover:text-kerf-fg"
            >
              ×
            </button>
          </div>
        </div>

        {error ? <p className="mt-3 text-[11px] text-kerf-danger">{error}</p> : null}
        {!info && busy ? (
          <p className="kerf-mono mt-6 text-center text-[11px] text-kerf-faint">正在检测…</p>
        ) : null}

        {info ? (
          <div className="mt-4 space-y-2.5">
            <Row title="切片器" ok={info.slicers.ready}>
              <p>
                {info.slicers.ready
                  ? `当前：${info.slicers.engineLabel || "已就绪"}。`
                  : info.slicers.hint || "未检测到切片器。"}
              </p>
              <p>
                装好 Bambu Studio 或 OrcaSlicer 后点「重新检测」，再到打印页选机型、工艺和材料。
              </p>
            </Row>

            <Row title="Bambu 打印机" ok={info.printers.bambu.configured}>
              <p>
                需要把官方开发者 SDK 封成 <code className="kerf-mono">module:factory</code>，实现
                status / upload / start / pause / resume / stop，再设置
                <code className="kerf-mono"> {info.printers.bambu.env}</code>。
              </p>
              <p>{info.printers.bambu.hint}</p>
              {info.printers.bambu.error ? (
                <p className="text-kerf-warn">当前：{info.printers.bambu.error}</p>
              ) : null}
            </Row>

            <Row title="Moonraker 打印机" ok={info.printers.moonraker.configured}>
              <p>
                设备需运行 Klipper + Moonraker，设置
                <code className="kerf-mono"> {info.printers.moonraker.env}</code> 为局域网地址。
              </p>
              <p>{info.printers.moonraker.hint}</p>
            </Row>

            <div className="rounded-kerf-lg border border-kerf-line bg-kerf-alt/40 p-3">
              <div className="flex items-center gap-2">
                <span className="text-[12px] font-medium text-kerf-fg">外部模型源</span>
                <span className="kerf-mono ml-auto text-[9px] text-kerf-faint">本地标准件库无需令牌</span>
              </div>
              <ul className="mt-2 space-y-2">
                {info.sources.map((source) => (
                  <li key={source.id} className="flex items-start gap-2">
                    <span className="mt-1.5">
                      <Dot ok={source.configured} />
                    </span>
                    <div className="min-w-0">
                      <p className="text-[11px] text-kerf-fg">
                        {source.label}
                        <code className="kerf-mono ml-1.5 text-[10px] text-kerf-muted">
                          {source.env}
                        </code>
                      </p>
                      <p className="text-[10px] leading-4 text-kerf-faint">{source.hint}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}