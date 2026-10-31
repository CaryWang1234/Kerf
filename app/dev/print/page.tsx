"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import DevShell, { ToolButton, ToolLink, type DevStatusItem } from "@/components/shell/DevShell";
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
import { getSlicers, updateSlicerSettings } from "@/lib/slicers/client";
import type {
  SlicerCatalog,
  SlicerOverrides,
  SlicerSettingsUpdate,
} from "@/lib/slicers/types";
import { ORIGIN_LABELS, setWorkbenchAssembly, useWorkbench, type WorkbenchOrigin } from "@/lib/workbench";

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
  const workbench = useWorkbench();
  const initial = useRef({ assembly: workbench.assembly, origin: workbench.origin }).current;
  const [assembly, setAssembly] = useState<Assembly | null>(initial.assembly);
  const [origin, setOrigin] = useState<WorkbenchOrigin | null>(initial.origin);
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
  const [slicers, setSlicers] = useState<SlicerCatalog | null>(null);
  const [slicerError, setSlicerError] = useState<string | null>(null);
  const [slicerBusy, setSlicerBusy] = useState(false);
  const [bedMm, setBedMm] = useState(220);
  const [layerDraft, setLayerDraft] = useState("");
  const [infillDraft, setInfillDraft] = useState("");

  const bedRef = useRef(220);
  const assemblyRef = useRef<Assembly | null>(initial.assembly);
  const slicerRef = useRef<SlicerCatalog | null>(null);
  const slicerQueue = useRef<Promise<void>>(Promise.resolve());
  const pendingSlicerWrites = useRef(0);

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

  const runPlate = useCallback(async (target: Assembly, bed = bedRef.current) => {
    setBusy("plate");
    setSlice(null);
    try {
      setPlate(await requestPlate(target, bed));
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

  const loadSlicers = useCallback(
    async (refresh = false) => {
      if (refresh) setSlicerBusy(true);
      setSlicerError(null);
      try {
        const data = await getSlicers();
        slicerRef.current = data;
        setSlicers(data);
        const nextBed = data.settings.bedMmMin ?? 220;
        if (nextBed !== bedRef.current) {
          bedRef.current = nextBed;
          setBedMm(nextBed);
          const current = assemblyRef.current;
          if (current) void runPlate(current, nextBed);
        }
      } catch (error) {
        setSlicerError(error instanceof Error ? error.message : "无法读取切片设置");
      } finally {
        if (refresh) setSlicerBusy(false);
      }
    },
    [runPlate],
  );

  const applySlicerPatch = useCallback(
    (patch: SlicerSettingsUpdate) => {
      pendingSlicerWrites.current += 1;
      setSlicerBusy(true);
      slicerQueue.current = slicerQueue.current
        .then(async () => {
          try {
            const current = slicerRef.current;
            if (!current || !current.settings.engine) return;
            setSlicerError(null);
            const overrides = patch.overrides
              ? { ...current.settings.overrides, ...patch.overrides }
              : undefined;
            const result = await updateSlicerSettings({
              engine: current.settings.engine,
              ...patch,
              ...(overrides ? { overrides } : {}),
            });
            if (!result.ok || !result.settings) {
              setSlicerError(result.error ?? "切片设置保存失败");
              return;
            }
            const next: SlicerCatalog = {
              ...current,
              engines: result.engines ?? current.engines,
              settings: result.settings,
            };
            slicerRef.current = next;
            setSlicers(next);
            setSlice(null);
            const nextBed = result.settings.bedMmMin ?? 220;
            if (nextBed !== bedRef.current) {
              bedRef.current = nextBed;
              setBedMm(nextBed);
              const active = assemblyRef.current;
              if (active) void runPlate(active, nextBed);
            }
          } catch (error) {
            setSlicerError(error instanceof Error ? error.message : "切片设置保存失败");
          } finally {
            pendingSlicerWrites.current -= 1;
            if (pendingSlicerWrites.current === 0) setSlicerBusy(false);
          }
        })
        .catch(() => undefined);
    },
    [runPlate],
  );

  function saveOverrides(patch: Partial<SlicerOverrides>) {
    if (!slicerRef.current) return;
    applySlicerPatch({ overrides: patch });
  }

  function commitLayerHeight() {
    const raw = layerDraft.trim();
    if (!raw) {
      saveOverrides({ layerHeightMm: null });
      return;
    }
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 0.04 || value > 1) {
      setSlicerError("层高需在 0.04–1.0 mm 之间");
      return;
    }
    saveOverrides({ layerHeightMm: Math.round(value * 1000) / 1000 });
  }

  function commitInfill() {
    const raw = infillDraft.trim();
    if (!raw) {
      saveOverrides({ infillPct: null });
      return;
    }
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 0 || value > 100) {
      setSlicerError("填充需在 0–100% 之间");
      return;
    }
    saveOverrides({ infillPct: Math.round(value * 10) / 10 });
  }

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
      setOrigin("demo");
      setWorkbenchAssembly(eightUp, "demo");
      await runPlate(eightUp);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "无法生成示例排盘");
    } finally {
      setBusy(null);
    }
  }, [runPlate]);

  useEffect(() => {
    if (initial.assembly) {
      setBusy(null);
      void runPlate(initial.assembly);
    } else {
      void initialize();
    }
    void loadSlicers();
    void refreshPrinter("bambu");
    void refreshPrinter("moonraker");
  }, [initial.assembly, initialize, loadSlicers, refreshPrinter, runPlate]);

  useEffect(() => {
    assemblyRef.current = assembly;
  }, [assembly]);

  useEffect(() => {
    const overrides = slicers?.settings.overrides;
    setLayerDraft(overrides?.layerHeightMm != null ? String(overrides.layerHeightMm) : "");
    setInfillDraft(overrides?.infillPct != null ? String(overrides.infillPct) : "");
  }, [slicers?.settings.overrides.layerHeightMm, slicers?.settings.overrides.infillPct]);

  const runSlice = useCallback(async () => {
    if (!assembly) return;
    setBusy("slice");
    try {
      setSlice(await requestSlice(assembly, assembly.name, bedRef.current));
    } catch (error) {
      setSlice({
        ok: false,
        stage: "slice",
        error: error instanceof Error ? error.message : "切片失败",
        hint: "检查 sidecar 与切片设置",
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

  const slicerReady = Boolean(slicers?.settings.ready);
  const status: DevStatusItem[] = [
    { label: "BED", value: `${Math.round(bedMm)} × ${Math.round(bedMm)} MM` },
    {
      label: "SLICER",
      value: slicers?.settings.engineLabel?.toUpperCase() || "…",
      tone: slicerError ? "error" : "default",
    },
    { label: "SOURCE", value: origin ? ORIGIN_LABELS[origin] : "—" },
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
          <ToolLink href="/dev/model">去建模</ToolLink>
          <ToolButton onClick={() => void initialize()} disabled={busy !== null}>
            载入示例
          </ToolButton>
          <ToolButton onClick={() => assembly && void runPlate(assembly)} disabled={!assembly || busy !== null}>
            重新排盘
          </ToolButton>
          <ToolButton variant="primary" onClick={() => void runSlice()} disabled={!assembly || busy !== null || slicerBusy || !slicerReady}>
            切片
          </ToolButton>
        </>
      }
      status={status}
    >
      <div className="h-full min-h-0 overflow-y-auto p-3 lg:p-5 xl:overflow-hidden">
        <div className="flex flex-col gap-3 xl:grid xl:h-full xl:min-h-0 xl:grid-cols-[minmax(0,1fr)_400px]">
          <section className="relative flex min-h-[260px] shrink-0 items-center justify-center overflow-hidden rounded-kerf-2xl border border-kerf-line bg-kerf-card p-6 xl:min-h-0">
            {loadError ? (
              <p className="max-w-sm text-center text-sm text-kerf-danger">{loadError}</p>
            ) : (
              <PlateSvg plate={plate} loading={busy === "load" || busy === "plate"} />
            )}
          </section>

          <aside className="kerf-no-scrollbar -mr-1 min-h-0 space-y-3 overflow-y-auto pr-1">
            <SlicerCard
              catalog={slicers}
              busy={slicerBusy}
              error={slicerError}
              layerDraft={layerDraft}
              infillDraft={infillDraft}
              onRefresh={() => void loadSlicers(true)}
              onEngine={(engine) =>
                void applySlicerPatch({ engine, machine: "", process: "", filament: "" })
              }
              onMachine={(machine) => void applySlicerPatch({ machine })}
              onProcess={(process) => void applySlicerPatch({ process })}
              onFilament={(filament) => void applySlicerPatch({ filament })}
              onLayerChange={setLayerDraft}
              onLayerCommit={commitLayerHeight}
              onInfillChange={setInfillDraft}
              onInfillCommit={commitInfill}
              onSupport={(value) =>
                saveOverrides({ support: value === "" ? null : value === "1" })
              }
            />
            <section className="overflow-hidden rounded-kerf-2xl border border-kerf-line bg-kerf-card">
              <div className="flex h-10 items-center justify-between border-b border-kerf-line px-3.5">
                <span className="text-[12px] font-medium text-kerf-fg">流水线</span>
                <span className="kerf-mono rounded-full border border-kerf-line px-2 py-0.5 text-[9px] tracking-[0.14em] text-kerf-faint">
                  8-UP
                </span>
              </div>

              <div className="divide-y divide-kerf-line/70">
                <Step
                  index="01"
                  label="装配"
                  value={assembly ? `${assembly.instances.length} 个实例 · ${assembly.name}` : "—"}
                />
                <Step
                  index="02"
                  label="排盘"
                  value={
                    plate?.ok
                      ? `${plate.count} 件 · 间距 ${plate.spacingMm} mm`
                      : plate
                        ? plate.error
                        : "—"
                  }
                  bad={plate ? !plate.ok : false}
                />
                <Step
                  index="03"
                  label="切片"
                  value={
                    slice?.ok
                      ? `${slice.filename} · ${(slice.gcodeBytes / 1024).toFixed(1)} KB${
                          slice.printTime ? ` · ${slice.printTime}` : ""
                        }`
                      : slice
                        ? slice.error
                        : "等待切片"
                  }
                  bad={slice ? !slice.ok : false}
                />
              </div>

              {slice && !slice.ok ? (
                <div className="border-t border-kerf-line/70 px-3.5 py-2.5">
                  <p className="text-[10px] leading-4 text-kerf-muted">{slice.hint}</p>
                  {slice.stderrTail ? (
                    <pre className="kerf-mono mt-2 max-h-24 overflow-auto whitespace-pre-wrap break-all rounded-kerf-sm bg-kerf-alt p-2 text-[9px] leading-4 text-kerf-muted">
                      {slice.stderrTail}
                    </pre>
                  ) : null}
                </div>
              ) : null}
            </section>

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
      </div>
    </DevShell>
  );
}

function PlateSvg({ plate, loading }: { plate: PlateResult | null; loading: boolean }) {
  if (!plate) {
    return (
      <p className="kerf-mono text-[11px] text-kerf-muted">
        {loading ? "正在生成 8-up 排盘…" : "没有排盘数据"}
      </p>
    );
  }
  if (!plate.ok) {
    return <p className="max-w-sm text-center text-sm text-kerf-danger">{plate.error}</p>;
  }
  const bed = plate.bedMm;
  const grid = Array.from(
    { length: Math.max(0, Math.floor(bed / 10) - 1) },
    (_, index) => 10 * (index + 1),
  );
  return (
    <svg viewBox={`-6 -6 ${bed + 12} ${bed + 12}`} className="h-full max-h-[68vh] w-full max-w-[68vh]" role="img">
      <rect
        x="0"
        y="0"
        width={bed}
        height={bed}
        rx="4"
        fill="var(--kerf-bg-alt)"
        stroke="var(--kerf-line)"
        strokeWidth="0.6"
      />
      {grid.map((position) => (
        <g key={position}>
          <line
            x1={position}
            y1="0"
            x2={position}
            y2={bed}
            stroke="var(--kerf-line)"
            strokeOpacity="0.6"
            strokeWidth="0.4"
          />
          <line
            x1="0"
            y1={position}
            x2={bed}
            y2={position}
            stroke="var(--kerf-line)"
            strokeOpacity="0.6"
            strokeWidth="0.4"
          />
        </g>
      ))}
      {plate.items.map((item, index) => (
        <g key={item.instanceId}>
          <rect
            x={item.offsetMm[0]}
            y={item.offsetMm[1]}
            width={item.widthMm}
            height={item.depthMm}
            rx="2"
            fill="var(--kerf-accent)"
            fillOpacity="0.16"
            stroke="var(--kerf-accent)"
            strokeWidth="0.5"
          />
          <text
            x={item.offsetMm[0] + item.widthMm / 2}
            y={item.offsetMm[1] + item.depthMm / 2 + 1.5}
            textAnchor="middle"
            fontSize="5"
            fill="var(--kerf-accent)"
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
    <div className="flex items-start gap-3 px-3.5 py-3">
      <span className="kerf-mono flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-kerf-line text-[9px] text-kerf-faint">
        {index}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[11px] text-kerf-muted">{label}</p>
        <p className={`kerf-mono mt-1 break-words text-[10px] leading-4 ${bad ? "text-kerf-danger" : "text-kerf-fg"}`}>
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
    <section className="rounded-kerf-2xl border border-kerf-line bg-kerf-card px-3.5 py-3.5">
      <div className="flex items-center justify-between">
        <span className="kerf-mono text-[10px] tracking-[0.16em] text-kerf-fg">
          {PRINTER_LABELS[kind]}
        </span>
        <button
          type="button"
          onClick={onRefresh}
          disabled={busy}
          className="kerf-mono text-[9px] text-kerf-faint transition hover:text-kerf-accent disabled:opacity-40"
        >
          REFRESH
        </button>
      </div>

      {status ? (
        <>
          <div className="mt-2 flex items-center justify-between">
            <span className="kerf-mono text-[10px] uppercase text-kerf-fg">{status.state}</span>
            <span className="kerf-mono text-[10px] text-kerf-muted">
              {status.progressPct != null ? `${status.progressPct.toFixed(0)}%` : "—"}
            </span>
          </div>
          <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-kerf-line">
            <div
              className="h-full rounded-full bg-kerf-accent transition-[width] duration-300"
              style={{ width: `${Math.min(100, Math.max(0, status.progressPct ?? 0))}%` }}
            />
          </div>
          <div className="kerf-mono mt-2 grid grid-cols-2 gap-1 text-[9px] text-kerf-muted">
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
        <p className="kerf-mono mt-2 text-[10px] leading-4 text-kerf-muted">
          {view.error ?? "未连接"}
        </p>
      )}

      {view.error && status ? (
        <p className="kerf-mono mt-1 text-[9px] leading-4 text-kerf-danger">{view.error}</p>
      ) : null}
      {view.hint ? (
        <p className="mt-1 text-[9px] leading-4 text-kerf-faint">{view.hint}</p>
      ) : null}

      <div className="mt-2 flex items-center gap-2">
        <label className="kerf-mono cursor-pointer rounded-full border border-kerf-line bg-kerf-alt px-2.5 py-1 text-[9px] text-kerf-muted transition hover:border-kerf-line-strong hover:text-kerf-fg">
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
          <span className="kerf-mono min-w-0 flex-1 truncate text-[9px] text-kerf-faint">{remotePath}</span>
        ) : null}
        <ToolButton
          variant="primary"
          onClick={() => onAction("start")}
          disabled={busy || !remotePath || !status || !canPerform(status.state, "start")}
        >
          开始打印
        </ToolButton>
      </div>
    </section>
  );
}

function printerSummary(view: PrinterView): string {
  if (view.status) return view.status.state.toUpperCase();
  if (view.error) return "NOT READY";
  return "…";
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block min-w-0">
      <span className="kerf-mono mb-1 block text-[9px] tracking-[0.12em] text-kerf-faint">
        {label}
      </span>
      {children}
    </label>
  );
}

function SlicerCard({
  catalog,
  busy,
  error,
  layerDraft,
  infillDraft,
  onRefresh,
  onEngine,
  onMachine,
  onProcess,
  onFilament,
  onLayerChange,
  onLayerCommit,
  onInfillChange,
  onInfillCommit,
  onSupport,
}: {
  catalog: SlicerCatalog | null;
  busy: boolean;
  error: string | null;
  layerDraft: string;
  infillDraft: string;
  onRefresh: () => void;
  onEngine: (engine: string) => void;
  onMachine: (machine: string) => void;
  onProcess: (process: string) => void;
  onFilament: (filament: string) => void;
  onLayerChange: (value: string) => void;
  onLayerCommit: () => void;
  onInfillChange: (value: string) => void;
  onInfillCommit: () => void;
  onSupport: (value: string) => void;
}) {
  const settings = catalog?.settings;
  const engines = catalog?.engines ?? [];
  const disabled = busy || !catalog || engines.length === 0;
  const selectClass =
    "kerf-mono h-8 w-full appearance-none rounded-kerf-sm border border-kerf-line bg-kerf-bg px-2 text-[10px] text-kerf-fg outline-none transition focus:border-kerf-line-strong disabled:opacity-50";
  const inputClass =
    "kerf-mono h-8 w-full rounded-kerf-sm border border-kerf-line bg-kerf-bg px-2 text-[10px] text-kerf-fg outline-none transition focus:border-kerf-line-strong disabled:opacity-50 placeholder:text-kerf-faint";
  const engine = engines.find((item) => item.id === settings?.engine);

  return (
    <section className="overflow-hidden rounded-kerf-2xl border border-kerf-line bg-kerf-card">
      <div className="flex h-10 items-center justify-between border-b border-kerf-line px-3.5">
        <div className="flex items-center gap-2">
          <span className="text-[12px] font-medium text-kerf-fg">切片设置</span>
          {busy ? <span className="kerf-mono text-[9px] text-kerf-faint">保存中…</span> : null}
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={busy}
          className="kerf-mono text-[9px] text-kerf-faint transition hover:text-kerf-accent disabled:opacity-40"
        >
          REFRESH
        </button>
      </div>

      <div className="space-y-2.5 px-3.5 py-3">
        {!settings ? (
          <p className="kerf-mono text-[10px] leading-4 text-kerf-muted">
            {error ?? "正在检测切片器…"}
          </p>
        ) : settings.engine == null ? (
          <>
            <p className="text-[10px] leading-4 text-kerf-muted">{settings.hint}</p>
            {error ? (
              <p className="kerf-mono text-[9px] leading-4 text-kerf-danger">{error}</p>
            ) : null}
          </>
        ) : (
          <>
            <Field label="切片器">
              <select
                value={settings.engine}
                onChange={(event) => onEngine(event.target.value)}
                disabled={disabled || engines.length < 2}
                className={selectClass}
              >
                {engines.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </Field>

            <Field label="机型">
              <select
                value={settings.machine?.path ?? ""}
                onChange={(event) => onMachine(event.target.value)}
                disabled={disabled}
                className={selectClass}
              >
                {settings.machines.length === 0 ? (
                  <option value="">未发现机型预设</option>
                ) : null}
                {settings.machines.map((machine) => (
                  <option key={machine.path} value={machine.path}>
                    {machine.name}
                  </option>
                ))}
              </select>
            </Field>

            <Field label="质量档（工艺）">
              <select
                value={settings.process?.path ?? ""}
                onChange={(event) => onProcess(event.target.value)}
                disabled={disabled || settings.processOptions.length === 0}
                className={selectClass}
              >
                {settings.processOptions.length === 0 ? (
                  <option value="">未发现工艺预设</option>
                ) : null}
                {settings.processOptions.map((process) => (
                  <option key={process.path} value={process.path}>
                    {process.name}
                  </option>
                ))}
              </select>
            </Field>

            <Field label="材料">
              <select
                value={settings.filament?.path ?? ""}
                onChange={(event) => onFilament(event.target.value)}
                disabled={disabled || settings.filamentOptions.length === 0}
                className={selectClass}
              >
                {settings.filamentOptions.length === 0 ? (
                  <option value="">未发现材料预设</option>
                ) : null}
                {settings.filamentOptions.map((filament) => (
                  <option key={filament.path} value={filament.path}>
                    {filament.name}
                  </option>
                ))}
              </select>
            </Field>

            <div className="grid grid-cols-3 gap-2">
              <Field label="层高 mm">
                <input
                  value={layerDraft}
                  onChange={(event) => onLayerChange(event.target.value)}
                  onBlur={onLayerCommit}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      onLayerCommit();
                    }
                  }}
                  placeholder="预设"
                  inputMode="decimal"
                  disabled={disabled}
                  className={inputClass}
                />
              </Field>
              <Field label="填充 %">
                <input
                  value={infillDraft}
                  onChange={(event) => onInfillChange(event.target.value)}
                  onBlur={onInfillCommit}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      onInfillCommit();
                    }
                  }}
                  placeholder="预设"
                  inputMode="decimal"
                  disabled={disabled}
                  className={inputClass}
                />
              </Field>
              <Field label="支撑">
                <select
                  value={
                    settings.overrides.support == null
                      ? ""
                      : settings.overrides.support
                        ? "1"
                        : "0"
                  }
                  onChange={(event) => onSupport(event.target.value)}
                  disabled={disabled}
                  className={selectClass}
                >
                  <option value="">预设</option>
                  <option value="1">开</option>
                  <option value="0">关</option>
                </select>
              </Field>
            </div>

            <p className="text-[9px] leading-4 text-kerf-faint">
              {settings.ready
                ? `${engine?.label ?? settings.engineLabel} · ${Math.round(
                    settings.bedMmMin ?? 220,
                  )} mm 热床 · 空白项跟随预设`
                : settings.hint}
            </p>
            {error ? (
              <p className="kerf-mono text-[9px] leading-4 text-kerf-danger">{error}</p>
            ) : null}
            {engine?.envConfigured && !settings.ready ? (
              <p className="kerf-mono text-[9px] leading-4 text-kerf-faint">
                检测到 KERF_ORCA_SETTINGS / KERF_ORCA_FILAMENTS，可直接切片。
              </p>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}
