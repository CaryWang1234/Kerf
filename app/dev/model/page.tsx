"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import AskAiButton from "@/components/ai/AskAiButton";
import BomPanel from "@/components/bom/BomPanel";
import ParamPanel from "@/components/params/ParamPanel";
import ModelSearch from "@/components/search/ModelSearch";
import DevShell, { ToolButton, ToolLink, type DevStatusItem } from "@/components/shell/DevShell";
import { IconSearch, IconTerminal } from "@/components/shell/icons";
import { buildAssemblyFromMesh, IDENTITY_MAT4 } from "@/lib/importers/common";
import { parseFile } from "@/lib/importers";
import { bomSnippetForFastener, printableRowNumbers } from "@/lib/bom/rows";
import type { Instance, Part } from "@/lib/ir/types";
import { extractScadParams, paramValues, rewriteScadParam } from "@/lib/kernels/scad-params";
import type { ParamDef } from "@/lib/kernels/types";
import {
  fetchModel,
  renderModel,
  SidecarError,
  getDefaultModel,
  getHealth,
} from "@/lib/sidecar/client";
import { reportToPrintability } from "@/lib/sidecar/report";
import type {
  BomRow,
  SearchModelResult,
  SidecarHealth,
  SidecarReport,
} from "@/lib/sidecar/types";
import {
  getWorkbench,
  setWorkbenchAssembly,
  setWorkbenchBom,
  setWorkbenchScad,
  useWorkbench,
  useWorkbenchUi,
} from "@/lib/workbench";

const AssemblyViewer = dynamic(() => import("@/components/viewport/AssemblyViewer"), {
  ssr: false,
  loading: () => <ViewerLoading label="正在加载 3D 视口…" />,
});

const ScadEditor = dynamic(() => import("@/components/model/ScadEditor"), {
  ssr: false,
  loading: () => <ViewerLoading label="正在加载编辑器…" />,
});

type Phase = "loading" | "ready" | "rendering" | "error" | "offline" | "empty";

interface RenderError {
  stage: string;
  error: string;
  hint: string;
  stderrTail: string;
}

export default function ModelPage() {
  const [source, setSource] = useState("");
  const [params, setParams] = useState<ParamDef[]>([]);
  const [values, setValues] = useState<Record<string, number>>({});
  const [modelName, setModelName] = useState("phone-holder.scad");
  // 当前零件归 store 所有：建模页不再自己存一份，缩放等跨页操作才会立刻反映到视口
  const workbench = useWorkbench();
  const assembly = workbench.assembly;
  const hydrated = workbench.hydrated;
  const projectId = workbench.project?.id ?? null;
  const [report, setReport] = useState<SidecarReport | null>(null);
  const [health, setHealth] = useState<SidecarHealth | null>(null);
  const [durationMs, setDurationMs] = useState<number | null>(null);
  const [phase, setPhase] = useState<Phase>("loading");
  const [error, setError] = useState<RenderError | null>(null);
  const [bomItems, setBomItems] = useState<{ name: string; qty: number }[]>([]);
  const [bomRows, setBomRows] = useState<BomRow[]>([]);
  const [explode, setExplode] = useState(0);
  const [searchOpen, setSearchOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  /** 搜索导入的外部零件：SCAD 重渲染会重建装配，导入件需要跨渲染保留 */
  const importedExtrasRef = useRef<{ parts: Part[]; instances: Instance[] } | null>(null);

  const renderSequence = useRef(0);
  const debounceTimer = useRef<number | null>(null);
  const restoredFor = useRef<string | null>(null);
  const exampleRequested = useRef(false);

  const doRender = useCallback(
    async (nextSource: string, nextValues: Record<string, number>, nextName: string) => {
      const sequence = ++renderSequence.current;
      setPhase("rendering");
      try {
        const result = await renderModel({ source: nextSource, params: nextValues });
        if (sequence !== renderSequence.current) return false;
        if (!result.ok) {
          setError({
            stage: result.stage,
            error: result.error,
            hint: result.hint,
            stderrTail: result.stderrTail,
          });
          setPhase("error");
          return false;
        }

        const mesh = {
          positions: Float32Array.from(result.mesh.positions),
          indices: Uint32Array.from(result.mesh.indices),
        };
        const nextAssembly = buildAssemblyFromMesh({
          fileName: nextName,
          format: "scad",
          mesh,
          printability: reportToPrintability(result.report),
        });
        const extras = importedExtrasRef.current;
        const mergedAssembly = extras
          ? {
              ...nextAssembly,
              parts: [...nextAssembly.parts, ...extras.parts],
              instances: [...nextAssembly.instances, ...extras.instances],
            }
          : nextAssembly;
        setWorkbenchAssembly(mergedAssembly, "model");
        setWorkbenchScad({ modelName: nextName, source: nextSource, values: nextValues });
        setReport(result.report);
        setBomItems(result.bomItems ?? []);
        setDurationMs(result.durationMs);
        setError(null);
        setPhase("ready");
        return true;
      } catch (cause) {
        if (sequence !== renderSequence.current) return false;
        const message = cause instanceof Error ? cause.message : "渲染失败";
        const hint = cause instanceof SidecarError ? cause.hint : "";
        setError({ stage: "sidecar", error: message, hint, stderrTail: "" });
        setPhase("offline");
        return false;
      }
    },
    [],
  );

  /** 从项目恢复编辑器：空项目不自动灌示例，页面不再自带 demo 兜底 */
  const restoreFromStore = useCallback(async () => {
    importedExtrasRef.current = null;
    setNotice(null);
    setError(null);
    setReport(null);
    setDurationMs(null);

    const store = getWorkbench();
    if (!store.assembly && !store.scad) {
      setModelName("untitled.scad");
      setSource("");
      setParams([]);
      setValues({});
      setPhase("empty");
      return;
    }
    if (store.scad) {
      const definitions = extractScadParams(store.scad.source);
      setModelName(store.scad.modelName);
      setSource(store.scad.source);
      setParams(definitions);
      setValues(store.scad.values);
      if (store.assembly) {
        setPhase("ready");
        return;
      }
      await doRender(store.scad.source, store.scad.values, store.scad.modelName);
      return;
    }
    // 只有导入件：编辑器留空，免得把示例源码误当成当前模型
    setSource("");
    setParams([]);
    setValues({});
    setPhase("ready");
    setNotice("当前零件来自导入，几何只读；改尺寸请回第 1 步用零件工具。");
  }, [doRender]);

  const startExample = useCallback(async () => {
    setPhase("loading");
    setNotice(null);
    try {
      const model = await getDefaultModel();
      if (!model.ok) throw new Error("sidecar 没有返回示例模型");
      const definitions = extractScadParams(model.source);
      const initialValues = paramValues(definitions);
      setModelName(model.name);
      setSource(model.source);
      setParams(definitions);
      setValues(initialValues);
      const ok = await doRender(model.source, initialValues, model.name);
      if (ok) setNotice("示例已加载：右侧参数可以直接改，改完自动重渲染。");
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "无法加载示例模型";
      const hint = cause instanceof SidecarError ? cause.hint : "";
      setError({ stage: "sidecar", error: message, hint, stderrTail: "" });
      setPhase("offline");
    }
  }, [doRender]);

  useEffect(() => {
    if (!hydrated || !projectId || restoredFor.current === projectId) return;
    restoredFor.current = projectId;
    void restoreFromStore();
    return () => {
      if (debounceTimer.current) window.clearTimeout(debounceTimer.current);
    };
  }, [hydrated, projectId, restoreFromStore]);

  // 从其它页的「用示例走一遍」进来：URL 带 example=1，水合确认项目为空后自动开始
  useEffect(() => {
    if (!hydrated || assembly || exampleRequested.current) return;
    if (new URLSearchParams(window.location.search).get("example") !== "1") return;
    exampleRequested.current = true;
    window.history.replaceState(null, "", window.location.pathname);
    void startExample();
  }, [assembly, hydrated, startExample]);

  // 提示只负责“刚发生的事”，二十秒后收走；左栏会一直保留当前零件的状态
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 20000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    let cancelled = false;
    getHealth()
      .then((serviceHealth) => {
        if (!cancelled) setHealth(serviceHealth);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const scheduleRender = useCallback(
    (nextSource: string, nextValues: Record<string, number>) => {
      if (debounceTimer.current) window.clearTimeout(debounceTimer.current);
      setPhase("rendering");
      debounceTimer.current = window.setTimeout(() => {
        void doRender(nextSource, nextValues, modelName);
      }, 260);
    },
    [doRender, modelName],
  );

  const handleSourceChange = useCallback(
    (nextSource: string) => {
      setSource(nextSource);
      const definitions = extractScadParams(nextSource);
      const nextValues = paramValues(definitions);
      setParams(definitions);
      setValues(nextValues);
      scheduleRender(nextSource, nextValues);
    },
    [scheduleRender],
  );

  const handleParamChange = useCallback(
    (name: string, value: number) => {
      let nextSource = source;
      try {
        nextSource = rewriteScadParam(source, name, value);
      } catch {
        // 源码正在编辑、行已变化时忽略本次改写，等下轮解析
      }
      const nextValues = { ...values, [name]: value };
      setSource(nextSource);
      setValues(nextValues);
      setParams(extractScadParams(nextSource));
      scheduleRender(nextSource, nextValues);
    },
    [scheduleRender, source, values],
  );

  const handleInsertFastener = useCallback(
    (result: SearchModelResult) => {
      const snippet = bomSnippetForFastener({
        title: result.title,
        standard: typeof result.meta.standard === "string" ? result.meta.standard : undefined,
        threadPitchMm:
          typeof result.meta.threadPitchMm === "number" ? result.meta.threadPitchMm : undefined,
      });
      handleSourceChange(`${source.replace(/\s*$/, "\n")}\n${snippet}`);
    },
    [handleSourceChange, source],
  );

  const handleImportModel = useCallback(
    async (result: SearchModelResult) => {
      setImporting(true);
      setNotice(null);
      try {
        const payload = await fetchModel({ source: result.source, id: result.id });
        if (!payload.ok || !payload.dataBase64 || !payload.filename) {
          setNotice(payload.error ?? "模型下载失败");
          return;
        }
        const bytes = Uint8Array.from(atob(payload.dataBase64), (char) => char.charCodeAt(0));
        const file = new File([bytes], payload.filename, { type: "model/gltf-binary" });
        const parsed = await parseFile(file);
        const part = parsed.parts[0];
        if (!part) {
          setNotice("下载的模型没有有效几何");
          return;
        }
        const extra = {
          parts: [part],
          instances: [
            { id: crypto.randomUUID(), partId: part.id, transform: IDENTITY_MAT4, qty: 1 },
          ],
        };
        const previous = importedExtrasRef.current;
        importedExtrasRef.current = previous
          ? {
              parts: [...previous.parts, ...extra.parts],
              instances: [...previous.instances, ...extra.instances],
            }
          : extra;
        setNotice(`已导入：${result.title}`);
        void doRender(source, values, modelName);
      } catch (cause) {
        setNotice(cause instanceof Error ? cause.message : "模型导入失败");
      } finally {
        setImporting(false);
      }
    },
    [doRender, source, values],
  );

  const handleLoadHistory = useCallback(
    async (result: SearchModelResult) => {
      setNotice(null);
      try {
        const payload = await fetchModel({ source: "history", id: result.id, kind: "history" });
        if (!payload.ok || !payload.text) {
          setNotice(payload.error ?? "历史项目读取失败");
          return;
        }
        importedExtrasRef.current = null;
        setModelName(payload.filename ?? result.title);        handleSourceChange(payload.text);
      } catch (cause) {
        setNotice(cause instanceof Error ? cause.message : "历史项目读取失败");
      }
    },
    [handleSourceChange],
  );

  const handleExportPdf = useCallback(
    async (rows: BomRow[]) => {
      setNotice(null);
      try {
        const result = await renderModel({ source, params: values, withImages: true });
        if (!result.ok) {
          setNotice(result.error);
          return;
        }
        setWorkbenchBom({ title: modelName, rows, images: result.images });
        window.open("/dev/bom", "_blank");
      } catch (cause) {
        setNotice(cause instanceof Error ? cause.message : "生成 PDF 前置渲染失败");
      }
    },
    [modelName, source, values],
  );

  const bomNumbers = useMemo(() => {
    const numbers = printableRowNumbers(bomRows);
    if (!assembly || numbers.size === 0) return null;
    const map: Record<string, number> = {};
    for (const part of assembly.parts) {
      const rowNo = numbers.get(part.name);
      if (rowNo != null) map[part.id] = rowNo;
    }
    return Object.keys(map).length > 0 ? map : null;
  }, [assembly, bomRows]);

  // 建模页状态发布给 AI 快照（面板打开时自动上报）
  useWorkbenchUi({
    page: "model",
    phase,
    renderError: error ? `${error.stage}：${error.error}` : null,
    issues: report?.issues ?? [],
    params: params.map((item) => ({
      name: item.name,
      value: values[item.name] ?? item.value,
      min: item.min,
      max: item.max,
    })),
  });

  const SEARCH_MIME = "application/x-kerf-search";
  const handleViewportDrop = useCallback(
    (event: DragEvent<HTMLElement>) => {
      event.preventDefault();
      const raw = event.dataTransfer.getData(SEARCH_MIME);
      if (!raw) return;
      try {
        const result = JSON.parse(raw) as SearchModelResult;
        if (result.kind === "model") void handleImportModel(result);
        else if (result.kind === "fastener") handleInsertFastener(result);
        else if (result.kind === "history") void handleLoadHistory(result);
      } catch {
        setNotice("拖入的搜索结果无效");
      }
    },
    [handleImportModel, handleInsertFastener, handleLoadHistory],
  );
  const handleViewportDragOver = useCallback((event: DragEvent<HTMLElement>) => {
    if (!event.dataTransfer.types.includes(SEARCH_MIME)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  }, []);

  const status: DevStatusItem[] = [
    { label: "MODEL", value: modelName },
    { label: "KERNEL", value: "SCAD" },
    {
      label: "OPENSCAD",
      value: health?.openscad.available ? "READY" : health ? "MISSING" : "UNKNOWN",
      tone: health && !health.openscad.available ? "error" : "default",
    },
    { label: "MESH", value: report ? `${report.triangleCount} TRI` : "—" },
    {
      label: "WALL",
      value: report?.minWallMm != null ? `${report.minWallMm.toFixed(2)} MM` : "—",
      tone: report?.minWallMm != null && report.minWallMm < 0.8 ? "error" : "default",
    },
    { label: "RENDER", value: durationMs != null ? `${durationMs} MS` : "—" },
  ];

  return (
    <DevShell
      title="建模"
      actions={
        <>
          <ToolButton onClick={() => setSearchOpen(true)} disabled={importing}>
            {importing ? "导入中…" : "搜模型"}
          </ToolButton>
          <ToolButton
            onClick={() => void doRender(source, values, modelName)}
            disabled={phase === "rendering" || phase === "loading" || !source.trim()}
          >
            重新渲染
          </ToolButton>
          {assembly ? (
            <ToolLink href="/dev/print" variant="primary">
              去打印
            </ToolLink>
          ) : null}
        </>
      }
      status={status}
    >
      {hydrated && phase === "empty" ? (
        <EmptyProjectState onExample={() => void startExample()} />
      ) : (
      <div className="flex h-full min-h-0 flex-col gap-3 overflow-y-auto p-3 lg:p-5 xl:grid xl:grid-cols-[minmax(320px,38%)_minmax(0,1fr)_300px] xl:overflow-hidden">
        <div className="flex flex-col gap-3 xl:contents">
          <section className="flex h-[240px] min-h-0 min-w-0 shrink-0 flex-col overflow-hidden rounded-kerf-2xl border border-kerf-line bg-kerf-card xl:h-auto">
            <div className="flex h-10 shrink-0 items-center justify-between border-b border-kerf-line px-3.5">
              <span className="kerf-mono truncate text-[11px] text-kerf-fg">
                {source ? modelName : "无源码"}
              </span>
              {source ? (
                <span className="kerf-mono rounded-full border border-kerf-line px-2 py-0.5 text-[9px] tracking-[0.14em] text-kerf-faint">
                  OPENSCAD
                </span>
              ) : null}
            </div>
            <div className="min-h-0 flex-1">
              {source ? (
                <ScadEditor value={source} onChange={handleSourceChange} />
              ) : (
                <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
                  <p className="text-[12px] text-kerf-muted">这个零件来自导入，没有 OpenSCAD 源码。</p>
                  <p className="kerf-mono text-[10px] leading-5 text-kerf-faint">
                    改尺寸用第 1 步的零件工具；想用代码建模，可以从示例开始。
                  </p>
                </div>
              )}
            </div>
          </section>

          <section
            className="relative h-[260px] min-h-0 min-w-0 shrink-0 overflow-hidden rounded-kerf-2xl border border-kerf-line bg-kerf-card xl:h-auto"
            onDrop={handleViewportDrop}
            onDragOver={handleViewportDragOver}
          >
            {assembly ? (
              <AssemblyViewer
                assembly={assembly}
                enableControls
                exploded={explode}
                bomNumbers={bomNumbers}
              />
            ) : (
              <ViewerState phase={phase} onRetry={() => void startExample()} />
            )}

            <div className="pointer-events-auto absolute bottom-4 right-4 flex items-center gap-2 rounded-full border border-kerf-line bg-kerf-card/70 px-3 py-1.5 shadow-lg shadow-black/20 backdrop-blur-md">
              <span className="kerf-mono text-[9px] tracking-[0.14em] text-kerf-faint">爆炸</span>
              <input
                type="range"
                min={0}
                max={100}
                value={Math.round(explode * 100)}
                onChange={(event) => setExplode(Number(event.target.value) / 100)}
                className="h-1 w-24 accent-kerf-accent"
                aria-label="爆炸图系数"
              />
            </div>

            {notice ? (
              <div className="absolute left-4 bottom-16 max-w-[60%] rounded-kerf-lg border border-kerf-line bg-kerf-card/80 px-3 py-2 shadow-lg shadow-black/20 backdrop-blur-md">
                <p className="text-[11px] leading-5 text-kerf-fg">{notice}</p>
              </div>
            ) : null}

            <span className="kerf-mono pointer-events-none absolute left-4 top-4 rounded-full border border-kerf-line bg-kerf-card/70 px-2.5 py-1 text-[9px] tracking-[0.18em] text-kerf-faint shadow-lg shadow-black/20 backdrop-blur-md">
              220 × 220 MM · Z-UP
            </span>

            {phase === "rendering" && (
              <div className="absolute inset-x-0 top-0 h-0.5 animate-pulse bg-kerf-accent/70" />
            )}

            {error && (
              <div className="absolute inset-x-4 bottom-4 max-h-[72%] overflow-auto rounded-kerf-lg border border-kerf-danger/40 bg-kerf-card/95 p-3.5 shadow-lg shadow-black/20 backdrop-blur-md">
                <p className="kerf-mono text-[9px] uppercase tracking-[0.18em] text-kerf-danger">
                  RENDER FAILED · {error.stage}
                </p>
                <p className="mt-1 text-xs leading-5 text-kerf-fg">{error.error}</p>
                {error.hint ? (
                  <p className="mt-1 text-[11px] leading-5 text-kerf-muted">{error.hint}</p>
                ) : null}
                {error.stderrTail ? (
                  <pre className="kerf-mono mt-2 max-h-32 overflow-auto whitespace-pre-wrap break-all rounded-kerf-sm bg-kerf-alt p-2 text-[10px] leading-4 text-kerf-muted">
                    {error.stderrTail}
                  </pre>
                ) : null}
                <div className="mt-2.5">
                  <AskAiButton
                    label="让 AI 修复"
                    prompt={`渲染失败（阶段 ${error.stage}）：${error.error}${error.hint ? `；提示：${error.hint}` : ""}。用 get_workspace 读当前源码定位问题，改完必须重新渲染直到成功；只修错误，不要改模型的功能意图。`}
                  />
                </div>
              </div>
            )}
          </section>
        </div>

        <aside className="flex h-[280px] shrink-0 flex-col overflow-hidden rounded-kerf-2xl border border-kerf-line bg-kerf-card xl:h-auto xl:min-h-0">
          <div className="flex h-10 shrink-0 items-center justify-between border-b border-kerf-line px-3.5">
            <span className="text-[12px] font-medium text-kerf-fg">参数</span>
            <span className="kerf-mono rounded-full border border-kerf-line px-2 py-0.5 text-[9px] text-kerf-faint">
              {params.length}
            </span>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <ParamPanel
              params={params}
              values={values}
              onChange={handleParamChange}
              disabled={phase === "loading"}
            />
            <InspectionPanel report={report} />
            <BomPanel
              assembly={assembly}
              purchasedItems={bomItems}
              dirty={phase === "rendering" || phase === "loading"}
              modelName={modelName}
              source={source}
              onExportPdf={(rows) => void handleExportPdf(rows)}
              onRowsChange={setBomRows}
            />
          </div>
        </aside>
      </div>
      )}

      <ModelSearch
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        onInsertFastener={handleInsertFastener}
        onImportModel={(result) => void handleImportModel(result)}
        onLoadHistory={(result) => void handleLoadHistory(result)}
      />
    </DevShell>
  );
}

function InspectionPanel({ report }: { report: SidecarReport | null }) {
  return (
    <div className="border-t border-kerf-line">
      <div className="flex h-10 items-center justify-between border-b border-kerf-line px-3.5">
        <span className="text-[12px] font-medium text-kerf-fg">检查</span>
        <span className="kerf-mono text-[9px] tracking-[0.14em] text-kerf-faint">SIDECAR</span>
      </div>
      <dl className="divide-y divide-kerf-line/70">
        <ReportRow label="MANIFOLD" value={report ? String(report.manifold) : "—"} bad={report ? !report.manifold : false} />
        <ReportRow label="WATERTIGHT" value={report ? String(report.watertight) : "—"} bad={report ? !report.watertight : false} />
        <ReportRow
          label="MIN WALL"
          value={report?.minWallMm != null ? `${report.minWallMm.toFixed(2)} mm` : "—"}
          bad={report?.minWallMm != null && report.minWallMm < 0.8}
        />
        <ReportRow label="VOLUME" value={report ? `${report.volumeCm3.toFixed(2)} cm³` : "—"} />
        <ReportRow label="TRIANGLES" value={report ? report.triangleCount.toLocaleString("zh-CN") : "—"} />
      </dl>
      {report && report.issues.length > 0 ? (
        <div className="border-t border-kerf-line/70 px-3 py-2">
          <ul className="space-y-1">
            {report.issues.map((issue) => (
              <li key={issue} className="text-[10px] leading-4 text-kerf-danger">
                {issue}
              </li>
            ))}
          </ul>
          <div className="mt-2">
            <AskAiButton
              label="让 AI 修复"
              prompt={`可打印性检查报了 ${report.issues.length} 个问题：${report.issues.join("；")}。改源码把它们清零（数值问题用 set_param，结构问题用 set_scad_source），每改一次看工具返回的 report，直到 manifold、水密与最小壁厚都合格。不要靠删除特征来消掉问题。`}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}

function ReportRow({ label, value, bad = false }: { label: string; value: string; bad?: boolean }) {
  return (
    <div className="flex items-center justify-between px-3.5 py-2.5">
      <dt className="kerf-mono text-[9px] tracking-[0.14em] text-kerf-faint">{label}</dt>
      <dd className={`kerf-mono text-[11px] ${bad ? "text-kerf-danger" : "text-kerf-fg"}`}>{value}</dd>
    </div>
  );
}

function EmptyProjectState({ onExample }: { onExample: () => void }) {
  return (
    <div className="flex h-full min-h-0 items-center justify-center p-3 lg:p-5">
      <div className="w-full max-w-[540px] rounded-kerf-2xl border border-kerf-line bg-kerf-card px-8 py-10 text-center">
        <p className="kerf-mono text-[9px] tracking-[0.18em] text-kerf-faint">第 2 步 · 建模 / 检查</p>
        <p className="mt-2 text-[22px] font-semibold tracking-tight text-kerf-fg">这个项目还没有零件</p>
        <p className="mx-auto mt-2.5 max-w-[420px] text-[12.5px] leading-6 text-kerf-muted">
          导入一个现成网格，或从一个参数化示例开始。有了零件，这里会给出尺寸、壁厚和悬空面，
          确认没问题就交给第 3 步切片。
        </p>
        <div className="mt-6 flex justify-center gap-2">
          <ToolLink href="/dev/preview">去导入</ToolLink>
          <ToolButton variant="primary" onClick={onExample}>
            用示例开始
          </ToolButton>
        </div>
        <p className="kerf-mono mt-4 text-[10px] leading-5 text-kerf-faint">
          示例是一个手机支架：改右侧参数会自动重渲染，不用写代码。
        </p>
      </div>
    </div>
  );
}

function ViewerState({ phase, onRetry }: { phase: Phase; onRetry: () => void }) {
  if (phase === "offline") {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-8 text-center">
        <span className="flex h-11 w-11 items-center justify-center rounded-kerf-xl border border-kerf-line bg-kerf-alt text-kerf-muted">
          <IconTerminal className="h-5 w-5" />
        </span>
        <p className="text-[15px] font-medium text-kerf-fg">Sidecar 未连接</p>
        <p className="max-w-sm text-xs leading-5 text-kerf-muted">
          在项目根目录启动 Python sidecar，然后重试。
        </p>
        <code className="kerf-mono rounded-full border border-kerf-line bg-kerf-alt px-3 py-1.5 text-[11px] text-kerf-muted">
          pnpm sidecar
        </code>
        <ToolButton variant="primary" onClick={onRetry}>
          重试
        </ToolButton>
      </div>
    );
  }
  return <ViewerLoading label={phase === "loading" ? "正在准备模型…" : "正在渲染…"} />;
}

function ViewerLoading({ label }: { label: string }) {
  return (
    <div className="kerf-mono flex h-full items-center justify-center gap-2 text-[11px] text-kerf-muted">
      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-kerf-accent" />
      {label}
    </div>
  );
}
