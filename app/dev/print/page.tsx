"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import AskAiButton from "@/components/ai/AskAiButton";
import QueueCard from "@/components/print/QueueCard";
import SetupGuide from "@/components/setup/SetupGuide";
import DevShell, { ToolButton, ToolLink, type DevStatusItem } from "@/components/shell/DevShell";
import { assemblyPrintableItems } from "@/lib/bom/rows";
import { AssemblySchema, type Assembly } from "@/lib/ir/types";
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
import { generateBom, getGcodeHistory, gcodeDownloadUrl } from "@/lib/sidecar/client";
import type { GcodeItem } from "@/lib/sidecar/types";
import { getSlicers, updateSlicerSettings } from "@/lib/slicers/client";
import type {
  OverrideSpec,
  SlicerCatalog,
  SlicerOverrides,
  SlicerSettingsUpdate,
} from "@/lib/slicers/types";
import {
  ORIGIN_LABELS,
  assemblyFingerprint,
  getWorkbench,
  setWorkbenchAssembly,
  setWorkbenchBom,
  setWorkbenchJob,
  useWorkbench,
  useWorkbenchUi,
} from "@/lib/workbench";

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

/** 控件标签只在 mm / % 时带单位后缀：壁数、支撑触发角度这类名字本身已经说明单位 */
function overrideCaption(spec: OverrideSpec): string {
  return spec.unit === "mm" || spec.unit === "%" ? `${spec.label} ${spec.unit}` : spec.label;
}

/** 只把已设置的覆盖项送进 AI 快照：null 表示跟随预设，占位没有信息量 */
function compactOverrides(overrides: SlicerOverrides): SlicerOverrides {
  const result: SlicerOverrides = {};
  for (const [key, value] of Object.entries(overrides)) {
    if (value !== null && value !== undefined) result[key] = value;
  }
  return result;
}

export default function PrintPage() {
  // 当前零件与这一盘的结果都归工作台：打印页不再拷一份到本地 state，
  // 否则在头部工具里缩放/垫底之后，视口和切片还停在旧几何上。
  const workbench = useWorkbench();
  const assembly = workbench.assembly;
  const origin = workbench.origin;
  const job = workbench.job;
  const hydrated = workbench.hydrated;
  const projectId = workbench.project?.id ?? null;
  const fingerprint = assembly ? assemblyFingerprint(assembly) : null;
  const plate = job?.plate ?? null;
  const slice = job?.slice ?? null;
  /** 结果是对旧几何算的：保留展示但必须显眼地标出来 */
  const stale = Boolean(job && fingerprint && job.fingerprint !== fingerprint);
  const [loadError, setLoadError] = useState<string | null>(null);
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
  const [setupOpen, setSetupOpen] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [moreOverrides, setMoreOverrides] = useState(false);

  const bedRef = useRef(220);
  const assemblyRef = useRef<Assembly | null>(assembly);
  const restoredFor = useRef<string | null>(null);
  const slicerRef = useRef<SlicerCatalog | null>(null);
  const slicerQueue = useRef<Promise<void>>(Promise.resolve());
  const pendingSlicerWrites = useRef(0);
  /** 一份（整套实例）的份数；排盘与 BOM 的需打印数读的都是 instance.qty */
  const copies = assembly?.instances.reduce((max, item) => Math.max(max, item.qty), 1) ?? 1;

  const adapters = useMemo<Record<PrinterKind, PrinterAdapter>>(
    () => ({ bambu: createBambuAdapter(), moonraker: createMoonrakerAdapter() }),
    [],
  );

  const overrideLabels = useMemo(
    () => new Map((slicers?.settings.overrideSpecs ?? []).map((spec) => [spec.key, spec.label])),
    [slicers?.settings.overrideSpecs],
  );

  // 打印页状态发布给 AI 快照：切片结果与打印机状态是模型最需要的上下文
  useWorkbenchUi({
    page: "print",
    phase: busy ? `执行中：${busy}` : "ready",
    renderError: slicerError ?? loadError,
    // 过期结果照样显示给人看，但不许进 AI 快照冒充当前状态
    plate: !stale && plate?.ok ? { count: plate.count, bedMm: plate.bedMm } : null,
    slice:
      !stale && slice
        ? slice.ok
          ? { ok: true, file: slice.filename, path: slice.gcodePath, printTime: slice.printTime }
          : { ok: false, error: slice.error }
        : null,
    printers: {
      bambu: printers.bambu.status?.state ?? (printers.bambu.configured ? "unknown" : "未配置"),
      moonraker:
        printers.moonraker.status?.state ?? (printers.moonraker.configured ? "unknown" : "未配置"),
    },
    slicer: slicers
      ? {
          engine: slicers.settings.engineLabel,
          machine: slicers.settings.machine?.name ?? null,
          process: slicers.settings.process?.name ?? null,
          filament: slicers.settings.filament?.name ?? null,
          ready: slicers.settings.ready,
          ...compactOverrides(slicers.settings.overrides),
        }
      : null,
  });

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
    const targetFingerprint = assemblyFingerprint(target);
    try {
      const result = await requestPlate(target, bed);
      // 排盘换了，旧的切片产物就不再对应这一盘
      setWorkbenchJob({
        fingerprint: targetFingerprint,
        plate: result,
        slice: null,
        updatedAt: Date.now(),
      });
    } catch (error) {
      setWorkbenchJob({
        fingerprint: targetFingerprint,
        plate: {
          ok: false,
          stage: "plate",
          error: error instanceof Error ? error.message : "排盘失败",
          hint: "检查 sidecar 是否运行",
        },
        slice: null,
        updatedAt: Date.now(),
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

  /** 切片设置一改，上一份 G-code 就不代表当前工艺了；排盘不受影响 */
  const clearSlice = useCallback(() => {
    const current = getWorkbench().job;
    if (!current) return;
    setWorkbenchJob({ ...current, slice: null, updatedAt: Date.now() });
  }, []);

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
            clearSlice();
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
    [clearSlice, runPlate],
  );

  /**
   * 份数写进 instance.qty：排盘按 qty 复制，BOM 的「需打印」也按 qty 求和，
   * 一个数字同时喂给两处，不再靠八连排示例凑件数。
   */
  function setCopies(next: number) {
    const current = getWorkbench().assembly;
    if (!current) return;
    const count = Math.max(1, Math.min(99, Math.round(next)));
    if (count === copies) return;
    const nextAssembly = AssemblySchema.parse({
      ...current,
      instances: current.instances.map((instance) => ({ ...instance, qty: count })),
    }) as Assembly;
    setWorkbenchAssembly(nextAssembly, getWorkbench().origin);
    void runPlate(nextAssembly);
  }

  function saveOverrides(patch: Partial<SlicerOverrides>) {
    if (!slicerRef.current) return;
    applySlicerPatch({ overrides: patch });
  }

  /** 客户端只做同样的范围守卫，数字来自服务端下发的 spec，错误文案也不在这儿写死 */
  function commitOverride(spec: OverrideSpec) {
    const raw = (drafts[spec.key] ?? "").trim();
    if (!raw) {
      saveOverrides({ [spec.key]: null });
      return;
    }
    const value = Number(raw);
    if (
      !Number.isFinite(value) ||
      (spec.min != null && value < spec.min) ||
      (spec.max != null && value > spec.max)
    ) {
      setSlicerError(spec.rangeText);
      return;
    }
    if (spec.integer && !Number.isInteger(value)) {
      setSlicerError(`${spec.label}需为整数`);
      return;
    }
    saveOverrides({ [spec.key]: value });
  }

  /** 项目换人或首次水合完成：有零件就只排一次盘，没零件就停在空状态 */
  useEffect(() => {
    if (!hydrated || !projectId || restoredFor.current === projectId) return;
    restoredFor.current = projectId;
    setLoadError(null);
    const current = getWorkbench().assembly;
    setBusy(null);
    if (!current) return;
    // 有新鲜结果就不白算一遍；零件改了也不自动重排，交给「结果过期」提示让人决定
    const existing = getWorkbench().job;
    const fresh = existing?.plate != null && existing.fingerprint === assemblyFingerprint(current);
    if (!fresh) void runPlate(current);
  }, [hydrated, projectId, runPlate]);

  useEffect(() => {
    void loadSlicers();
    void refreshPrinter("bambu");
    void refreshPrinter("moonraker");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    assemblyRef.current = assembly;
  }, [assembly]);

  const overridesKey = JSON.stringify(slicers?.settings.overrides ?? {});
  useEffect(() => {
    const next: Record<string, string> = {};
    for (const [key, value] of Object.entries(JSON.parse(overridesKey) as SlicerOverrides)) {
      next[key] = value == null ? "" : String(value);
    }
    setDrafts(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overridesKey]);

  const runSlice = useCallback(async () => {
    if (!assembly || !fingerprint) return;
    setBusy("slice");
    const keepPlate = getWorkbench().job?.plate ?? null;
    try {
      const result = await requestSlice(assembly, assembly.name, bedRef.current);
      setWorkbenchJob({ fingerprint, plate: keepPlate, slice: result, updatedAt: Date.now() });
    } catch (error) {
      setWorkbenchJob({
        fingerprint,
        plate: keepPlate,
        slice: {
          ok: false,
          stage: "slice",
          error: error instanceof Error ? error.message : "切片失败",
          hint: "检查 sidecar 与切片设置",
        },
        updatedAt: Date.now(),
      });
    } finally {
      setBusy(null);
    }
  }, [assembly, fingerprint]);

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
  const status: DevStatusItem[] = !assembly
    ? [
        // 空项目不摆“打印机没就绪”这类红字：没有零件时它们本来就不该被期待
        { label: "BED", value: `${Math.round(bedMm)} × ${Math.round(bedMm)} MM` },
        {
          label: "SLICER",
          value: slicers?.settings.engineLabel?.toUpperCase() || "…",
          tone: slicerError ? "error" : "default",
        },
        { label: "SOURCE", value: "—" },
      ]
    : [
        { label: "BED", value: `${Math.round(bedMm)} × ${Math.round(bedMm)} MM` },
        {
          label: "SLICER",
          value: slicers?.settings.engineLabel?.toUpperCase() || "…",
          tone: slicerError ? "error" : "default",
        },
        { label: "SOURCE", value: origin ? ORIGIN_LABELS[origin] : "—" },
        {
          label: "JOB",
          value: stale ? "过期" : slice?.ok ? "已切片" : plate?.ok ? "已排盘" : "—",
          tone: stale ? "error" : "default",
        },
        { label: "PLATE", value: plate?.ok ? `${plate.count} PCS` : "—" },
        {
          label: "GCODE",
          value: slice?.ok ? slice.filename : busy === "slice" ? "SLICING…" : "—",
          tone: slice && !slice.ok ? "error" : "default",
        },
        {
          label: "BAMBU",
          value: printerSummary(printers.bambu),
          tone: printers.bambu.error ? "error" : "default",
        },
        {
          label: "MOONRAKER",
          value: printerSummary(printers.moonraker),
          tone: printers.moonraker.error ? "error" : "default",
        },
      ];

  return (
    <DevShell
      title="打印"
      actions={
        <>
          <ToolLink href="/dev/model">去建模</ToolLink>
          <ToolButton onClick={() => assembly && void runPlate(assembly)} disabled={!assembly || busy !== null}>
            重新排盘
          </ToolButton>
          <ToolButton onClick={() => setSetupOpen(true)}>配置</ToolButton>
          <ToolButton variant="primary" onClick={() => void runSlice()} disabled={!assembly || busy !== null || slicerBusy || !slicerReady}>
            切片
          </ToolButton>
        </>
      }
      status={status}
    >
      <div className="h-full min-h-0 overflow-y-auto p-3 lg:p-5 xl:overflow-hidden">
        <div
          className={
            assembly
              ? "flex flex-col gap-3 xl:grid xl:h-full xl:min-h-0 xl:grid-cols-[minmax(0,1fr)_400px]"
              : "flex h-full min-h-0"
          }
        >
          <section className="relative flex min-h-[260px] flex-1 items-center justify-center overflow-hidden rounded-kerf-2xl border border-kerf-line bg-kerf-card p-6 xl:min-h-0">
            {!hydrated ? (
              <p className="kerf-mono text-[11px] text-kerf-faint">正在恢复项目…</p>
            ) : !assembly ? (
              <div className="max-w-[460px] text-center">
                <p className="kerf-mono text-[9px] tracking-[0.18em] text-kerf-faint">第 3 步 · 打印</p>
                <p className="mt-2 text-[22px] font-semibold tracking-tight text-kerf-fg">
                  这一步还没有零件
                </p>
                <p className="mx-auto mt-2.5 max-w-[400px] text-[12.5px] leading-6 text-kerf-muted">
                  有零件之后，这里会把它摆上热床、切片，产出两样东西：G-code（交给打印机）
                  和采购清单（缺什么买什么）。
                </p>
                <div className="mt-5 flex flex-wrap justify-center gap-2">
                  <ToolLink href="/dev/preview" variant="primary">
                    去导入
                  </ToolLink>
                  <ToolLink href="/dev/model">去建模</ToolLink>
                  <ToolLink href="/dev/model?example=1">用示例走一遍</ToolLink>
                </div>
                <p className="kerf-mono mt-4 text-[10px] leading-5 text-kerf-faint">
                  切片需要本机装有 Bambu Studio 或 OrcaSlicer；没有也能先看排盘和 BOM。
                </p>
              </div>
            ) : loadError ? (
              <div className="flex max-w-sm flex-col items-center gap-3">
                <p className="text-center text-sm text-kerf-danger">{loadError}</p>
                <AskAiButton
                  label="让 AI 看看"
                  prompt={`打印页载入装配失败：${loadError}。帮我确认当前模型有没有渲染成功、装配数据缺了什么，并给出下一步（需要的话直接同步或重渲染）。`}
                />
              </div>
            ) : (
              <PlateSvg plate={plate} loading={busy === "load" || busy === "plate"} />
            )}
          </section>

          {assembly ? (
          <aside className="kerf-no-scrollbar -mr-1 min-h-0 space-y-3 overflow-y-auto pr-1">
            <SlicerCard
              catalog={slicers}
              busy={slicerBusy}
              error={slicerError}
              drafts={drafts}
              showMore={moreOverrides}
              onToggleMore={() => setMoreOverrides((value) => !value)}
              onRefresh={() => void loadSlicers(true)}
              onEngine={(engine) =>
                void applySlicerPatch({ engine, machine: "", process: "", filament: "" })
              }
              onMachine={(machine) => void applySlicerPatch({ machine })}
              onProcess={(process) => void applySlicerPatch({ process })}
              onFilament={(filament) => void applySlicerPatch({ filament })}
              onDraftChange={(key, value) =>
                setDrafts((previous) => ({ ...previous, [key]: value }))
              }
              onCommit={commitOverride}
              onSelect={(spec, value) =>
                saveOverrides({
                  [spec.key]: value === "" ? null : spec.kind === "bool" ? value === "1" : value,
                })
              }
            />
            <section className="overflow-hidden rounded-kerf-2xl border border-kerf-line bg-kerf-card">
              <div className="flex h-10 items-center justify-between border-b border-kerf-line px-3.5">
                <span className="text-[12px] font-medium text-kerf-fg">流水线</span>
                <div className="flex items-center gap-1.5">
                  <span className="kerf-mono text-[9px] tracking-[0.14em] text-kerf-faint">份数</span>
                  <button
                    type="button"
                    onClick={() => setCopies(copies - 1)}
                    disabled={!assembly || copies <= 1 || busy !== null}
                    className="kerf-mono h-5 w-5 rounded-kerf-sm border border-kerf-line text-[11px] text-kerf-muted transition duration-[140ms] hover:border-kerf-line-strong hover:bg-kerf-hover hover:text-kerf-fg active:scale-95 active:duration-[90ms] disabled:opacity-35 disabled:hover:bg-transparent"
                  >
                    −
                  </button>
                  <span className="kerf-mono w-5 text-center text-[11px] text-kerf-fg">{copies}</span>
                  <button
                    type="button"
                    onClick={() => setCopies(copies + 1)}
                    disabled={!assembly || copies >= 99 || busy !== null}
                    className="kerf-mono h-5 w-5 rounded-kerf-sm border border-kerf-line text-[11px] text-kerf-muted transition duration-[140ms] hover:border-kerf-line-strong hover:bg-kerf-hover hover:text-kerf-fg active:scale-95 active:duration-[90ms] disabled:opacity-35 disabled:hover:bg-transparent"
                  >
                    +
                  </button>
                </div>
              </div>

              {stale ? (
                <div className="flex items-center justify-between gap-2 border-b border-kerf-line/70 bg-kerf-warn/10 px-3.5 py-2">
                  <span className="text-[10px] leading-4 text-kerf-warn">
                    零件已变，下面的结果是旧几何算的
                  </span>
                  <button
                    type="button"
                    onClick={() => assembly && void runPlate(assembly)}
                    disabled={busy !== null}
                    className="kerf-mono shrink-0 text-[10px] text-kerf-fg underline decoration-kerf-faint underline-offset-2 disabled:opacity-35"
                  >
                    重新排盘
                  </button>
                </div>
              ) : null}

              <div className="divide-y divide-kerf-line/70">
                <Step
                  index="01"
                  label="装配"
                  value={assembly ? `${copies} 份 · ${assembly.name}` : "—"}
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
                    !assembly
                      ? "—"
                      : !slicerReady
                        ? slicers
                          ? "未检测到切片器"
                          : "正在检测切片器…"
                        : slice?.ok
                          ? `${slice.filename} · ${(slice.gcodeBytes / 1024).toFixed(1)} KB${
                              slice.printTime ? ` · ${slice.printTime}` : ""
                            }`
                          : slice
                            ? slice.error
                            : "等待切片"
                  }
                  bad={Boolean((slice && !slice.ok) || (assembly && slicers && !slicerReady))}
                />
              </div>

              {assembly && slicers && !slicerReady ? (
                <div className="border-t border-kerf-line/70 px-3.5 py-2.5">
                  <p className="text-[10px] leading-4 text-kerf-warn">
                    没有可用的切片器：在下方 Slicer 卡片里选引擎，或装好 Bambu Studio / OrcaSlicer 后刷新。
                  </p>
                </div>
              ) : null}

              {slice && !slice.ok ? (
                <div className="border-t border-kerf-line/70 px-3.5 py-2.5">
                  <p className="text-[10px] leading-4 text-kerf-muted">{slice.hint}</p>
                  {slice.stderrTail ? (
                    <pre className="kerf-mono mt-2 max-h-24 overflow-auto whitespace-pre-wrap break-all rounded-kerf-sm bg-kerf-alt p-2 text-[9px] leading-4 text-kerf-muted">
                      {slice.stderrTail}
                    </pre>
                  ) : null}
                  <div className="mt-2.5">
                    <AskAiButton
                      label="让 AI 诊断切片"
                      prompt={`切片失败：${slice.error}${slice.hint ? `（界面提示：${slice.hint}）` : ""}。先对照工作台快照里的切片设置和模型尺寸，判断是设置问题还是模型问题：设置问题用 slicer_catalog + slicer_settings 调整，模型问题用 set_scad_source 改完重渲染，然后重新切片。不要发送打印。`}
                    />
                  </div>
                </div>
              ) : slice?.ok ? (
                <div className="border-t border-kerf-line/70 px-3.5 py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="kerf-mono truncate text-[9px] text-kerf-faint">
                      产物 {slice.filename}
                    </span>
                    <AskAiButton
                      label="让 AI 发送打印"
                      prompt={`界面已经切片成功，产物路径在工作台快照的「切片产物」里。按快照里在线的打印机选一台，用 send_to_printer 把该路径的 G-code 上传并开始打印。这一步不可逆，必须等我确认；我没确认之前不要说已发送。`}
                    />
                  </div>
                  <div className="mt-2 flex items-center gap-2">
                    <a
                      href={gcodeDownloadUrl(slice.filename)}
                      download={slice.filename}
                      className="kerf-mono shrink-0 rounded-kerf-sm border border-kerf-line px-2 py-1 text-[10px] text-kerf-fg transition duration-[140ms] hover:border-kerf-line-strong hover:bg-kerf-hover active:scale-[.97] active:duration-[90ms]"
                    >
                      下载 G-code
                    </a>
                    <span
                      className="kerf-mono min-w-0 flex-1 truncate text-[9px] text-kerf-faint"
                      title={slice.gcodePath}
                    >
                      {slice.gcodePath}
                    </span>
                  </div>
                  {slice.droppedOverrides && slice.droppedOverrides.length > 0 ? (
                    <p className="kerf-mono mt-2 text-[9px] leading-4 text-kerf-warn">
                      本引擎未生效：
                      {slice.droppedOverrides
                        .map((key) => overrideLabels.get(key) ?? key)
                        .join("、")}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </section>

            <QueueCard refreshKey={slice?.ok ? slice.filename : null} />

            {assembly ? <PrintBomCard assembly={assembly} /> : null}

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
            <GcodeHistoryCard refreshKey={slice?.ok ? slice.filename : null} />
          </aside>
        ) : null}
        </div>
      </div>
      <SetupGuide open={setupOpen} onClose={() => setSetupOpen(false)} />
    </DevShell>
  );
}

function PrintBomCard({ assembly }: { assembly: Assembly }) {
  const bom = useWorkbench().bom;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const items = assemblyPrintableItems(assembly);
  const total = items.reduce((sum, item) => sum + item.qty, 0);

  const openSheets = async () => {
    setBusy(true);
    setError(null);
    try {
      const payload = await generateBom({ parts: items, purchased: [] });
      if (!payload.ok || !payload.rows) {
        setError(payload.error ?? "物料清单生成失败");
        return;
      }
      setWorkbenchBom({ title: assembly.name, rows: payload.rows, images: [] });
      window.open("/dev/bom", "_blank");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "物料清单生成失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="overflow-hidden rounded-kerf-2xl border border-kerf-line bg-kerf-card">
      <div className="flex h-10 items-center justify-between border-b border-kerf-line px-3.5">
        <span className="text-[12px] font-medium text-kerf-fg">物料清单</span>
        <span className="kerf-mono text-[9px] tracking-[0.12em] text-kerf-faint">
          {items.length} 行 · {total} 件
        </span>
      </div>
      <ul className="divide-y divide-kerf-line/70">
        {items.slice(0, 4).map((item) => (
          <li key={item.name} className="flex items-center gap-2 px-3.5 py-1.5">
            <span className="min-w-0 flex-1 truncate text-[11px] text-kerf-fg">{item.name}</span>
            <span className="kerf-mono shrink-0 text-[10px] text-kerf-muted">×{item.qty}</span>
          </li>
        ))}
        {items.length > 4 ? (
          <li className="kerf-mono px-3.5 py-1.5 text-[9px] text-kerf-faint">
            还有 {items.length - 4} 行
          </li>
        ) : null}
      </ul>
      {error ? <p className="border-t border-kerf-line/70 px-3.5 py-2 text-[10px] text-kerf-danger">{error}</p> : null}
      <div className="flex items-center justify-between border-t border-kerf-line/70 px-3.5 py-2">
        <span className="kerf-mono text-[9px] text-kerf-faint">
          {bom ? "上次导出：" + bom.title : "数量来自装配实例"}
        </span>
        <button
          type="button"
          onClick={() => void openSheets()}
          disabled={busy || items.length === 0}
          className="kerf-mono text-[10px] text-kerf-fg underline decoration-kerf-faint underline-offset-2 transition hover:decoration-kerf-fg disabled:opacity-35"
        >
          {busy ? "生成中…" : "打开可打印版"}
        </button>
      </div>
    </section>
  );
}

function GcodeHistoryCard({ refreshKey }: { refreshKey: string | null }) {
  const [items, setItems] = useState<GcodeItem[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getGcodeHistory()
      .then((next) => {
        if (!cancelled) {
          setItems(next);
          setError(null);
        }
      })
      .catch((cause) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : "读取产物历史失败");
      });
    return () => {
      cancelled = true;
    };
  }, [refreshKey]);

  return (
    <section className="overflow-hidden rounded-kerf-2xl border border-kerf-line bg-kerf-card">
      <div className="flex h-10 items-center justify-between border-b border-kerf-line px-3.5">
        <span className="text-[12px] font-medium text-kerf-fg">产物历史</span>
        <span className="kerf-mono text-[9px] tracking-[0.12em] text-kerf-faint">
          {items.length ? `最近 ${items.length} 份` : "本机"}
        </span>
      </div>
      {items.length === 0 ? (
        <p className="px-3.5 py-3 text-[10px] leading-4 text-kerf-faint">
          {error ?? "切片成功后，G-code 会留在这里，随时可以下载。"}
        </p>
      ) : (
        <ul className="divide-y divide-kerf-line/70">
          {items.slice(0, 6).map((item) => {
            const time = new Date(item.updatedAt).toLocaleString("zh-CN", {
              month: "2-digit",
              day: "2-digit",
              hour: "2-digit",
              minute: "2-digit",
            });
            return (
              <li key={item.filename} className="flex items-center gap-2 px-3.5 py-2">
                <div className="min-w-0 flex-1">
                  <p className="kerf-mono truncate text-[10px] text-kerf-fg" title={item.filename}>
                    {item.filename}
                  </p>
                  <p className="kerf-mono text-[9px] text-kerf-faint">
                    {(item.bytes / 1024).toFixed(1)} KB · {time}
                  </p>
                </div>
                <a
                  href={gcodeDownloadUrl(item.filename)}
                  download={item.filename}
                  className="kerf-mono shrink-0 rounded-kerf-sm border border-kerf-line px-2 py-1 text-[10px] text-kerf-muted transition hover:border-kerf-line-strong hover:bg-kerf-hover hover:text-kerf-fg active:scale-[.97] active:duration-[90ms]"
                >
                  下载
                </a>
              </li>
            );
          })}
        </ul>
      )}
    </section>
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
  drafts,
  showMore,
  onToggleMore,
  onRefresh,
  onEngine,
  onMachine,
  onProcess,
  onFilament,
  onDraftChange,
  onCommit,
  onSelect,
}: {
  catalog: SlicerCatalog | null;
  busy: boolean;
  error: string | null;
  drafts: Record<string, string>;
  showMore: boolean;
  onToggleMore: () => void;
  onRefresh: () => void;
  onEngine: (engine: string) => void;
  onMachine: (machine: string) => void;
  onProcess: (process: string) => void;
  onFilament: (filament: string) => void;
  onDraftChange: (key: string, value: string) => void;
  onCommit: (spec: OverrideSpec) => void;
  onSelect: (spec: OverrideSpec, value: string) => void;
}) {
  const settings = catalog?.settings;
  const engines = catalog?.engines ?? [];
  const disabled = busy || !catalog || engines.length === 0;
  // 控件由服务端封闭清单驱动（CLAUDE.md §6.6）：界面不再自己维护参数名与范围
  const specs = settings?.overrideSpecs ?? [];
  const primarySpecs = specs.filter((spec) => spec.primary);
  const extraSpecs = specs.filter((spec) => !spec.primary);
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

            <div className="grid grid-cols-2 gap-2">
              {primarySpecs.map((spec) => (
                <OverrideField
                  key={spec.key}
                  spec={spec}
                  draft={drafts[spec.key] ?? ""}
                  value={settings.overrides[spec.key]}
                  disabled={disabled}
                  selectClass={selectClass}
                  inputClass={inputClass}
                  onDraftChange={onDraftChange}
                  onCommit={onCommit}
                  onSelect={onSelect}
                />
              ))}
            </div>

            {extraSpecs.length > 0 ? (
              <div className="space-y-2">
                <button
                  type="button"
                  onClick={onToggleMore}
                  aria-expanded={showMore}
                  className="kerf-mono text-[9px] text-kerf-faint transition hover:text-kerf-fg"
                >
                  {showMore ? "收起" : `更多参数（${extraSpecs.length}）`}
                </button>
                {showMore ? (
                  <div className="grid grid-cols-2 gap-2">
                    {extraSpecs.map((spec) => (
                      <OverrideField
                        key={spec.key}
                        spec={spec}
                        draft={drafts[spec.key] ?? ""}
                        value={settings.overrides[spec.key]}
                        disabled={disabled}
                        selectClass={selectClass}
                        inputClass={inputClass}
                        onDraftChange={onDraftChange}
                        onCommit={onCommit}
                        onSelect={onSelect}
                      />
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}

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

/** 一个覆盖参数的控件：数字用输入框，布尔与枚举用下拉，未核实的引擎下禁用并说明原因 */
function OverrideField({
  spec,
  draft,
  value,
  disabled,
  selectClass,
  inputClass,
  onDraftChange,
  onCommit,
  onSelect,
}: {
  spec: OverrideSpec;
  draft: string;
  value: string | number | boolean | null | undefined;
  disabled: boolean;
  selectClass: string;
  inputClass: string;
  onDraftChange: (key: string, value: string) => void;
  onCommit: (spec: OverrideSpec) => void;
  onSelect: (spec: OverrideSpec, value: string) => void;
}) {
  const usable = !disabled && spec.applies;
  const title = spec.applies
    ? spec.rangeText
    : "该引擎的 ini 键名未在本机核实，切片时会被丢弃（见 §6.6 规则 3）";

  if (spec.kind === "number") {
    return (
      <Field label={overrideCaption(spec)}>
        <input
          value={draft}
          onChange={(event) => onDraftChange(spec.key, event.target.value)}
          onBlur={() => onCommit(spec)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              onCommit(spec);
            }
          }}
          placeholder="预设"
          inputMode="decimal"
          disabled={!usable}
          title={title}
          className={inputClass}
        />
      </Field>
    );
  }

  if (spec.kind === "bool") {
    return (
      <Field label={overrideCaption(spec)}>
        <select
          value={value == null ? "" : value ? "1" : "0"}
          onChange={(event) => onSelect(spec, event.target.value)}
          disabled={!usable}
          title={title}
          className={selectClass}
        >
          <option value="">预设</option>
          <option value="1">开</option>
          <option value="0">关</option>
        </select>
      </Field>
    );
  }

  return (
    <Field label={overrideCaption(spec)}>
      <select
        value={typeof value === "string" ? value : ""}
        onChange={(event) => onSelect(spec, event.target.value)}
        disabled={!usable}
        title={title}
        className={selectClass}
      >
        <option value="">预设</option>
        {spec.options.map((option) => (
          <option key={option} value={option}>
            {spec.optionLabels[option] ?? option}
          </option>
        ))}
      </select>
    </Field>
  );
}
