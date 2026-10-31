"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import DevShell, { ToolButton, type DevStatusItem } from "@/components/shell/DevShell";
import { IDENTITY_MAT4, buildAssemblyFromMesh } from "@/lib/importers/common";
import { AssemblySchema, type Assembly } from "@/lib/ir/types";
import { extractScadParams, paramValues } from "@/lib/kernels/scad-params";
import { requestPlate, requestSlice } from "@/lib/plate/client";
import type { PlateResult, SliceResult } from "@/lib/plate/types";
import {
  PrinterError,
  createBambuAdapter,
  createMoonrakerAdapter,
  type PrinterAdapter,
} from "@/lib/printers/adapter";
import { canPerform } from "@/lib/printers/state-machine";
import type { PrinterKind, PrinterStatus } from "@/lib/printers/types";
import { getModel, renderModel } from "@/lib/sidecar/client";
import { reportToPrintability } from "@/lib/sidecar/report";

interface PrinterView {
  status?: PrinterStatus;
  error?: string;
  hint?: string;
  configured?: boolean;
}

const PRINTER_LABELS: Record<PrinterKind, string> = {
  bambu: "BAMBU LAB",
  moonraker: "MOONRAKER",
};

export default function PrintPage() {
  const [assembly, setAssembly] = useState<Assembly | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [plate, setPlate] = useState<PlateResult | null>(null);
  const [slice, setSlice] = useState<SliceResult | null>(null);
  const [busy, setBusy] = useState<"load" | "plate" | "slice" | null>("load");
  const [printers, setPrinters] = useState<Record<PrinterKind, PrinterView>>({
    bambu: {},
    moonraker: {},
  });
  const [remotePaths, setRemotePaths] = useState<Record<PrinterKind, string | null>>({
    bambu: null,
    moonraker: null,
  });
  const [printerBusy, setPrinterBusy] = useState<PrinterKind | null>(null);

  const adapters = useMemo<Record<PrinterKind, PrinterAdapter>>(
    () => ({ bambu: createBambuAdapter(), moonraker: createMoonrakerAdapter() }),
    [],
  );

  const refreshPrinter = useCallback(
    async (kind: PrinterKind) => {
      try {
        const status = await adapters[kind].getStatus();
        setPrinters((previous) => ({ ...previous, [kind]: { status } }));
      } catch (error) {
        if (error instanceof PrinterError) {
          setPrinters((previous) => ({
            ...previous,
            [kind]: { error: error.message, hint: error.hint, configured: error.configured },
          }));
        } else {
          setPrinters((previous) => ({
            ...previous,
            [kind]: { error: error instanceof Error ? error.message : "打印机不可用" },
          }));
        }
      }
    },
    [adapters],
  );

  const runPlate = useCallback(async (target: Assembly) => {
    setBusy("plate");
    setSlice(null);
    try {
      setPlate(await requestPlate(target));
    } catch (error) {
      setPlate({
        ok: false,
        stage: "plate",
        error: error instanceof Error ? error.message : "排盘失败",
        hint: "检查 sidecar 是否运行",
      });
    } finally {
      setBusy(null);
    }
  }, []);

  const initialize = useCallback(async () => {
    setBusy("load");
    setLoadError(null);
    try {
      const model = await getModel("print-tile.scad");
      const definitions = extractScadParams(model.source);
      const result = await renderModel({ source: model.source, params: paramValues(definitions) });
      if (!result.ok) throw new Error(result.error);

      const mesh = {
        positions: Float32Array.from(result.mesh.positions),
        indices: Uint32Array.from(result.mesh.indices),
      };
      const base = buildAssemblyFromMesh({
        fileName: model.name,
        format: "scad",
        mesh,
        printability: reportToPrintability(result.report),
      });
      const instances = Array.from({ length: 8 }, () => ({
        id: crypto.randomUUID(),
        partId: base.parts[0].id,
        transform: IDENTITY_MAT4,
        qty: 1,
      }));
      const eightUp = AssemblySchema.parse({ ...base, instances }) as Assembly;
      setAssembly(eightUp);
      await runPlate(eightUp);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "无法生成示例排盘");
    } finally {
      setBusy(null);
    }
  }, [runPlate]);

  useEffect(() => {
    void initialize();
    void refreshPrinter("bambu");
    void refreshPrinter("moonraker");
  }, [initialize, refreshPrinter]);

  const runSlice = useCallback(async () => {
    if (!assembly) return;
    setBusy("slice");
    try {
      setSlice(await requestSlice(assembly, assembly.name));
    } catch (error) {
      setSlice({
        ok: false,
        stage: "slice",
        error: error instanceof Error ? error.message : "切片失败",
        hint: "检查 sidecar 与 OrcaSlicer 配置",
      });
    } finally {
      setBusy(null);
    }
  }, [assembly]);

  const runPrinterAction = useCallback(
    async (kind: PrinterKind, action: "pause" | "resume" | "cancel" | "start") => {
      setPrinterBusy(kind);
      try {
        if (action === "start") {
          const remote = remotePaths[kind];
          if (!remote) return;
          await adapters[kind].startPrint(remote);
        } else if (action === "pause") {
          await adapters[kind].pause();
        } else if (action === "resume") {
          await adapters[kind].resume();
        } else {
          await adapters[kind].cancel();
        }
        await refreshPrinter(kind);
      } catch (error) {
        setPrinters((previous) => ({
          ...previous,
          [kind]: {
            ...previous[kind],
            error: error instanceof Error ? error.message : "动作失败",
            hint: error instanceof PrinterError ? error.hint : "",
          },
        }));
      } finally {
        setPrinterBusy(null);
      }
    },
    [adapters, refreshPrinter, remotePaths],
  );

  const uploadGcode = useCallback(
    async (kind: PrinterKind, file: File) => {
      setPrinterBusy(kind);
      try {
        const data = new Uint8Array(await file.arrayBuffer());
        const uploaded = await adapters[kind].uploadFile({ name: file.name, data });
        setRemotePaths((previous) => ({ ...previous, [kind]: uploaded.remotePath }));
      } catch (error) {
        setPrinters((previous) => ({
          ...previous,
          [kind]: {
            ...previous[kind],
            error: error instanceof Error ? error.message : "上传失败",
            hint: error instanceof PrinterError ? error.hint : "",
          },
        }));
      } finally {
        setPrinterBusy(null);
      }
    },
    [adapters],
  );

  const status: DevStatusItem[] = [
    { label: "BED", value: "220 × 220 MM" },
    { label: "PLATE", value: plate?.ok ? `${plate.count} PCS` : "—" },
    {
      label: "GCODE",
      value: slice?.ok ? slice.filename : busy === "slice" ? "SLICING…" : "—",
      tone: slice && !slice.ok ? "error" : "default",
    },
    { label: "BAMBU", value: printerSummary(printers.bambu), tone: printers.bambu.error ? "error" : "default" },
    {
      label: "MOONRAKER",
      value: printerSummary(printers.moonraker),
      tone: printers.moonraker.error ? "error" : "default",
    },
  ];

  return (
    <DevShell
      title="打印管线"
      eyebrow="P2"
      actions={
        <>
          <ToolButton onClick={() => assembly && void runPlate(assembly)} disabled={!assembly || busy !== null}>
            重新排盘
          </ToolButton>
          <ToolButton variant="primary" onClick={() => void runSlice()} disabled={!assembly || busy !== null}>
            切片
          </ToolButton>
        </>
      }
      status={status}
    >
      <div className="grid h-full min-h-0 grid-rows-[minmax(240px,1fr)_auto] xl:grid-cols-[minmax(0,1fr)_400px] xl:grid-rows-1">
        <section className="relative flex min-h-0 items-center justify-center border-b border-neutral-800 p-6 xl:border-b-0 xl:border-r">
          {loadError ? (
            <p className="max-w-sm text-center text-sm text-red-400">{loadError}</p>
          ) : (
            <PlateSvg plate={plate} loading={busy === "load" || busy === "plate"} />
          )}
        </section>

        <aside className="min-h-0 overflow-y-auto">
          <div className="flex h-9 items-center justify-between border-b border-neutral-800 px-3">
            <span className="text-[11px] text-neutral-300">流水线</span>
            <span className="kerf-mono text-[9px] tracking-[0.14em] text-neutral-600">8-UP</span>
          </div>

          <div className="divide-y divide-neutral-900">
            <Step
              index="01"
              label="装配"
              value={assembly ? `${assembly.instances.length} 个实例 · ${assembly.name}` : "—"}
            />
            <Step
              index="02"
              label="排盘"
              value={plate?.ok ? `${plate.count} 件 · 间距 ${plate.spacingMm} mm` : plate ? plate.error : "—"}
              bad={plate ? !plate.ok : false}
            />
            <Step
              index="03"
              label="切片"
              value={
                slice?.ok
                  ? `${slice.filename} · ${(slice.gcodeBytes / 1024).toFixed(1)} KB`
                  : slice
                    ? slice.error
                    : "等待切片"
              }
              bad={slice ? !slice.ok : false}
            />
          </div>

          {slice && !slice.ok ? (
            <div className="border-b border-neutral-900 px-3 py-2">
              <p className="text-[10px] leading-4 text-neutral-500">{slice.hint}</p>
              {slice.stderrTail ? (
                <pre className="kerf-mono mt-2 max-h-24 overflow-auto whitespace-pre-wrap break-all border border-neutral-900 p-2 text-[9px] leading-4 text-neutral-500">
                  {slice.stderrTail}
                </pre>
              ) : null}
            </div>
          ) : null}

          <PrinterCard
            kind="bambu"
            view={printers.bambu}
            busy={printerBusy === "bambu"}
            remotePath={remotePaths.bambu}
            onRefresh={() => void refreshPrinter("bambu")}
            onAction={(action) => void runPrinterAction("bambu", action)}
            onUpload={(file) => void uploadGcode("bambu", file)}
          />
          <PrinterCard
            kind="moonraker"
            view={printers.moonraker}
            busy={printerBusy === "moonraker"}
            remotePath={remotePaths.moonraker}
            onRefresh={() => void refreshPrinter("moonraker")}
            onAction={(action) => void runPrinterAction("moonraker", action)}
            onUpload={(file) => void uploadGcode("moonraker", file)}
          />
        </aside>
      </div>
    </DevShell>
  );
}

function PlateSvg({ plate, loading }: { plate: PlateResult | null; loading: boolean }) {
  if (!plate) {
    return (
      <p className="kerf-mono text-[11px] text-neutral-500">
        {loading ? "正在生成 8-up 排盘…" : "没有排盘数据"}
      </p>
    );
  }
  if (!plate.ok) {
    return <p className="max-w-sm text-center text-sm text-red-400">{plate.error}</p>;
  }
  return (
    <svg viewBox="-6 -6 232 232" className="h-full max-h-[68vh] w-full max-w-[68vh]" role="img">
      <rect x="0" y="0" width="220" height="220" fill="#000000" stroke="#333333" />
      {Array.from({ length: 21 }, (_, index) => 10 * (index + 1)).map((position) => (
        <g key={position}>
          <line x1={position} y1="0" x2={position} y2="220" stroke="#171717" strokeWidth="0.4" />
          <line x1="0" y1={position} x2="220" y2={position} stroke="#171717" strokeWidth="0.4" />
        </g>
      ))}
      {plate.items.map((item, index) => (
        <g key={item.instanceId}>
          <rect
            x={item.offsetMm[0]}
            y={item.offsetMm[1]}
            width={item.widthMm}
            height={item.depthMm}
            fill="#ffffff"
            fillOpacity="0.9"
          />
          <text
            x={item.offsetMm[0] + item.widthMm / 2}
            y={item.offsetMm[1] + item.depthMm / 2 + 1.5}
            textAnchor="middle"
            fontSize="5"
            fill="#000000"
            className="kerf-mono"
          >
            {index + 1}
          </text>
        </g>
      ))}
    </svg>
  );
}

function Step({
  index,
  label,
  value,
  bad = false,
}: {
  index: string;
  label: string;
  value: string;
  bad?: boolean;
}) {
  return (
    <div className="flex items-start gap-3 px-3 py-3">
      <span className="kerf-mono shrink-0 text-[9px] text-neutral-600">{index}</span>
      <div className="min-w-0 flex-1">
        <p className="text-[11px] text-neutral-300">{label}</p>
        <p className={`kerf-mono mt-1 break-words text-[10px] leading-4 ${bad ? "text-red-400" : "text-neutral-500"}`}>
          {value}
        </p>
      </div>
    </div>
  );
}

function PrinterCard({
  kind,
  view,
  busy,
  remotePath,
  onRefresh,
  onAction,
  onUpload,
}: {
  kind: PrinterKind;
  view: PrinterView;
  busy: boolean;
  remotePath: string | null;
  onRefresh: () => void;
  onAction: (action: "pause" | "resume" | "cancel" | "start") => void;
  onUpload: (file: File) => void;
}) {
  const status = view.status;
  return (
    <div className="border-t border-neutral-800 px-3 py-3">
      <div className="flex items-center justify-between">
        <span className="kerf-mono text-[10px] tracking-[0.16em] text-neutral-300">
          {PRINTER_LABELS[kind]}
        </span>
        <button
          type="button"
          onClick={onRefresh}
          disabled={busy}
          className="kerf-mono text-[9px] text-neutral-600 hover:text-white disabled:opacity-40"
        >
          REFRESH
        </button>
      </div>

      {status ? (
        <>
          <div className="mt-2 flex items-center justify-between">
            <span className="kerf-mono text-[10px] uppercase text-white">{status.state}</span>
            <span className="kerf-mono text-[10px] text-neutral-400">
              {status.progressPct != null ? `${status.progressPct.toFixed(0)}%` : "—"}
            </span>
          </div>
          <div className="mt-1 h-px w-full bg-neutral-800">
            <div
              className="h-px bg-white"
              style={{ width: `${Math.min(100, Math.max(0, status.progressPct ?? 0))}%` }}
            />
          </div>
          <div className="kerf-mono mt-2 grid grid-cols-2 gap-1 text-[9px] text-neutral-500">
            <span>NOZ {status.nozzleTempC ?? "—"} / {status.nozzleTargetC ?? "—"} °C</span>
            <span>BED {status.bedTempC ?? "—"} / {status.bedTargetC ?? "—"} °C</span>
            <span className="col-span-2 truncate">JOB {status.jobName ?? "—"}</span>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            <ToolButton
              onClick={() => onAction("pause")}
              disabled={busy || !canPerform(status.state, "pause")}
            >
              暂停
            </ToolButton>
            <ToolButton
              onClick={() => onAction("resume")}
              disabled={busy || !canPerform(status.state, "resume")}
            >
              继续
            </ToolButton>
            <ToolButton
              onClick={() => onAction("cancel")}
              disabled={busy || !canPerform(status.state, "cancel")}
            >
              取消
            </ToolButton>
          </div>
        </>
      ) : (
        <p className="kerf-mono mt-2 text-[10px] leading-4 text-neutral-500">
          {view.error ?? "未连接"}
        </p>
      )}

      {view.error && status ? (
        <p className="kerf-mono mt-1 text-[9px] leading-4 text-red-400">{view.error}</p>
      ) : null}
      {view.hint ? (
        <p className="mt-1 text-[9px] leading-4 text-neutral-600">{view.hint}</p>
      ) : null}

      <div className="mt-2 flex items-center gap-2">
        <label className="kerf-mono cursor-pointer border border-neutral-800 px-2 py-1 text-[9px] text-neutral-400 hover:border-neutral-600 hover:text-white">
          上传 G-CODE
          <input
            type="file"
            accept=".gcode"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) onUpload(file);
              event.target.value = "";
            }}
          />
        </label>
        {remotePath ? (
          <span className="kerf-mono min-w-0 flex-1 truncate text-[9px] text-neutral-500">{remotePath}</span>
        ) : null}
        <ToolButton
          onClick={() => onAction("start")}
          disabled={busy || !remotePath || !status || !canPerform(status.state, "start")}
        >
          开始打印
        </ToolButton>
      </div>
    </div>
  );
}

function printerSummary(view: PrinterView): string {
  if (view.status) return view.status.state.toUpperCase();
  if (view.error) return "NOT READY";
  return "…";
}
