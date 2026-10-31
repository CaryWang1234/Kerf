"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState } from "react";
import ParamPanel from "@/components/params/ParamPanel";
import DevShell, { ToolButton, ToolLink, type DevStatusItem } from "@/components/shell/DevShell";
import { IconTerminal } from "@/components/shell/icons";
import { buildAssemblyFromMesh } from "@/lib/importers/common";
import type { Assembly } from "@/lib/ir/types";
import { extractScadParams, paramValues, rewriteScadParam } from "@/lib/kernels/scad-params";
import type { ParamDef } from "@/lib/kernels/types";
import { SidecarError, getDefaultModel, getHealth, renderModel } from "@/lib/sidecar/client";
import { reportToPrintability } from "@/lib/sidecar/report";
import type { SidecarHealth, SidecarReport } from "@/lib/sidecar/types";
import { setWorkbenchAssembly, setWorkbenchScad } from "@/lib/workbench";

const AssemblyViewer = dynamic(() => import("@/components/viewport/AssemblyViewer"), {
  ssr: false,
  loading: () => <ViewerLoading label="正在加载 3D 视口…" />,
});

const ScadEditor = dynamic(() => import("@/components/model/ScadEditor"), {
  ssr: false,
  loading: () => <ViewerLoading label="正在加载编辑器…" />,
});

type Phase = "loading" | "ready" | "rendering" | "error" | "offline";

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
  const [assembly, setAssembly] = useState<Assembly | null>(null);
  const [report, setReport] = useState<SidecarReport | null>(null);
  const [health, setHealth] = useState<SidecarHealth | null>(null);
  const [durationMs, setDurationMs] = useState<number | null>(null);
  const [phase, setPhase] = useState<Phase>("loading");
  const [error, setError] = useState<RenderError | null>(null);

  const renderSequence = useRef(0);
  const debounceTimer = useRef<number | null>(null);
  const didInit = useRef(false);

  const doRender = useCallback(
    async (nextSource: string, nextValues: Record<string, number>, nextName: string) => {
      const sequence = ++renderSequence.current;
      setPhase("rendering");
      try {
        const result = await renderModel({ source: nextSource, params: nextValues });
        if (sequence !== renderSequence.current) return;
        if (!result.ok) {
          setError({
            stage: result.stage,
            error: result.error,
            hint: result.hint,
            stderrTail: result.stderrTail,
          });
          setPhase("error");
          return;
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
        setAssembly(nextAssembly);
        setWorkbenchAssembly(nextAssembly, "model");
        setWorkbenchScad({ modelName: nextName, source: nextSource, values: nextValues });
        setReport(result.report);
        setDurationMs(result.durationMs);
        setError(null);
        setPhase("ready");
      } catch (cause) {
        if (sequence !== renderSequence.current) return;
        const message = cause instanceof Error ? cause.message : "渲染失败";
        const hint = cause instanceof SidecarError ? cause.hint : "";
        setError({ stage: "sidecar", error: message, hint, stderrTail: "" });
        setPhase("offline");
      }
    },
    [],
  );

  const initialize = useCallback(async () => {
    setPhase("loading");
    try {
      const [model, serviceHealth] = await Promise.all([
        getDefaultModel(),
        getHealth().catch(() => null),
      ]);
      setHealth(serviceHealth);
      if (!model.ok) throw new Error("sidecar 没有返回示例模型");

      setModelName(model.name);
      setSource(model.source);
      const definitions = extractScadParams(model.source);
      const initialValues = paramValues(definitions);
      setParams(definitions);
      setValues(initialValues);
      await doRender(model.source, initialValues, model.name);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "无法加载示例模型";
      const hint = cause instanceof SidecarError ? cause.hint : "";
      setError({ stage: "sidecar", error: message, hint, stderrTail: "" });
      setPhase("offline");
    }
  }, [doRender]);

  useEffect(() => {
    if (didInit.current) return;
    didInit.current = true;
    void initialize();
    return () => {
      if (debounceTimer.current) window.clearTimeout(debounceTimer.current);
    };
  }, [initialize]);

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
      title="模型工作台"
      eyebrow="P1 · SCAD"
      actions={
        <>
          <ToolButton
            onClick={() => void doRender(source, values, modelName)}
            disabled={phase === "rendering" || phase === "loading"}
          >
            重新渲染
          </ToolButton>
          <ToolButton onClick={() => void initialize()}>重置示例</ToolButton>
          {assembly ? (
            <ToolLink href="/dev/print" variant="primary">
              去打印
            </ToolLink>
          ) : null}
        </>
      }
      status={status}
    >
      <div className="flex h-full min-h-0 flex-col gap-3 overflow-y-auto p-3 lg:p-5 xl:grid xl:grid-cols-[minmax(320px,38%)_minmax(0,1fr)_300px] xl:overflow-hidden">
        <div className="flex flex-col gap-3 xl:contents">
          <section className="flex h-[240px] min-h-0 min-w-0 shrink-0 flex-col overflow-hidden rounded-kerf-2xl border border-kerf-line bg-kerf-card xl:h-auto">
            <div className="flex h-10 shrink-0 items-center justify-between border-b border-kerf-line px-3.5">
              <span className="kerf-mono truncate text-[11px] text-kerf-fg">{modelName}</span>
              <span className="kerf-mono rounded-full border border-kerf-line px-2 py-0.5 text-[9px] tracking-[0.14em] text-kerf-faint">
                OPENSCAD
              </span>
            </div>
            <div className="min-h-0 flex-1">
              <ScadEditor value={source} onChange={handleSourceChange} />
            </div>
          </section>

          <section className="relative h-[260px] min-h-0 min-w-0 shrink-0 overflow-hidden rounded-kerf-2xl border border-kerf-line bg-kerf-card xl:h-auto">
            {assembly ? (
              <AssemblyViewer assembly={assembly} enableControls />
            ) : (
              <ViewerState phase={phase} onRetry={() => void initialize()} />
            )}

            <span className="kerf-mono pointer-events-none absolute left-4 top-4 rounded-full border border-kerf-line bg-kerf-card/90 px-2.5 py-1 text-[9px] tracking-[0.18em] text-kerf-faint backdrop-blur">
              220 × 220 MM · Z-UP
            </span>

            {phase === "rendering" && (
              <div className="absolute inset-x-0 top-0 h-0.5 animate-pulse bg-kerf-accent/70" />
            )}

            {error && (
              <div className="absolute inset-x-4 bottom-4 max-h-[72%] overflow-auto rounded-kerf-lg border border-kerf-danger/40 bg-kerf-card p-3.5">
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
          </div>
        </aside>
      </div>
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
        <ul className="space-y-1 border-t border-kerf-line/70 px-3 py-2">
          {report.issues.map((issue) => (
            <li key={issue} className="text-[10px] leading-4 text-kerf-danger">
              {issue}
            </li>
          ))}
        </ul>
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
  return <ViewerLoading label={phase === "loading" ? "正在加载示例模型…" : "正在渲染…"} />;
}

function ViewerLoading({ label }: { label: string }) {
  return (
    <div className="kerf-mono flex h-full items-center justify-center gap-2 text-[11px] text-kerf-muted">
      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-kerf-accent" />
      {label}
    </div>
  );
}
