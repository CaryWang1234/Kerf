"use client";

import dynamic from "next/dynamic";
import { useCallback, useMemo, useRef, useState, type DragEvent } from "react";
import AskAiButton from "@/components/ai/AskAiButton";
import PlacementTools from "@/components/parts/PlacementTools";
import ModelSearch from "@/components/search/ModelSearch";
import DevShell, { ToolButton, ToolLink, type DevStatusItem } from "@/components/shell/DevShell";
import { IconImport } from "@/components/shell/icons";
import {
  ACCEPTED_EXTENSIONS,
  ImportError,
  SIMPLIFY_TARGET_RATIO,
  SIMPLIFY_THRESHOLD_TRIANGLES,
  parseFile,
} from "@/lib/importers";
import { appendAssemblyPart, partBottomZMm, partSizeMm, scaleAssemblyPart, seatPartOnBed } from "@/lib/importers/common";
import { translateAssemblyPart } from "@/lib/importers/placement";
import { suggestUnitFix } from "@/lib/importers/units";
import type { Assembly, Part, Vec3 } from "@/lib/ir/types";
import { fetchModel } from "@/lib/sidecar/client";
import type { SearchModelResult } from "@/lib/sidecar/types";
import {
  applyWorkbenchEdit,
  getWorkbench,
  setWorkbenchAssembly,
  setWorkbenchScad,
  useWorkbench,
  useWorkbenchUi,
} from "@/lib/workbench";

const SEARCH_MIME = "application/x-kerf-search";

const AssemblyViewer = dynamic(() => import("@/components/viewport/AssemblyViewer"), {
  ssr: false,
  loading: () => (
    <div className="kerf-mono flex h-full items-center justify-center text-[11px] text-kerf-muted">
      正在加载 3D 视口…
    </div>
  ),
});

/** lineage[0] 形如 "stl:讲解石.stl"，去掉前缀就是当初拖进来的文件名 */
function fileNameOf(part: { name: string; provenance: { lineage: string[] } } | null): string | null {
  if (!part) return null;
  const lineage = part.provenance.lineage[0] ?? "";
  const colon = lineage.indexOf(":");
  return (colon >= 0 ? lineage.slice(colon + 1) : lineage) || part.name;
}

function lastLineageValue(part: Part, tag: string): string | null {
  for (let index = part.provenance.lineage.length - 1; index >= 0; index--) {
    const entry = part.provenance.lineage[index];
    if (entry.startsWith(`${tag}:`)) return entry.slice(tag.length + 1);
  }
  return null;
}

/** 导入器/工具留在 lineage 里的事实，界面直接引用同一份，不另开状态 */
function describeProcessedPart(part: Part | null): string | null {
  if (!part) return null;
  const bits: string[] = [];
  const simplify = lastLineageValue(part, "simplify");
  if (simplify) {
    const [from, to] = simplify.split(":").map(Number);
    if (Number.isFinite(from) && Number.isFinite(to)) {
      bits.push(`自动减面 ${from.toLocaleString("zh-CN")} → ${to.toLocaleString("zh-CN")} 面`);
    }
  }
  const seat = lastLineageValue(part, "seat");
  if (seat) {
    const mm = Number(seat);
    if (Number.isFinite(mm)) bits.push(`垫底 ${mm > 0 ? "+" : ""}${mm.toFixed(2)} mm`);
  }
  const move = lastLineageValue(part, "move");
  if (move) {
    const axes = move.split(",").map(Number);
    if (axes.length === 3 && axes.every(Number.isFinite)) {
      bits.push(`移动 ${axes.map((value) => value.toFixed(1)).join(", ")} mm`);
    }
  }
  return bits.length ? bits.join(" · ") : null;
}

export default function PreviewPage() {
  // 当前零件是三个页面共享的状态：这里只读 store，不再自己留一份副本，
  // 否则切页重挂载就会显示成空的，看起来像导入的东西丢了。
  const { assembly, hydrated, origin } = useWorkbench();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [seatOnImport, setSeatOnImport] = useState(true);
  const [simplifyOnImport, setSimplifyOnImport] = useState(true);
  const [selectedPartId, setSelectedPartId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useWorkbenchUi({
    page: "preview",
    phase: busy ? "parsing" : assembly ? "ready" : "empty",
    renderError: error,
  });

  /** 只在单件导入时垫底（新导入的文件永远是一个 Part） */
  const seatIfChosen = useCallback(
    (next: Assembly) =>
      seatOnImport ? seatPartOnBed(next, next.parts[next.parts.length - 1].id) : next,
    [seatOnImport],
  );

  const loadFile = useCallback(
    async (file: File) => {
      setBusy(true);
      setError(null);
      try {
        const parsed = await parseFile(file, { simplify: simplifyOnImport });
        const next = seatIfChosen(parsed);
        console.log("[kerf] imported assembly", next);
        setWorkbenchAssembly(next, "import");
        setWorkbenchScad(null);
      } catch (cause) {
        // 导入失败保留当前零件：清空会就地卸载 3D 视口（React 19 + R3F 的
        // removeChild 问题），而且用户本来也不该因为选错文件丢掉手上的模型
        if (cause instanceof ImportError) {
          setError(`${cause.message}${cause.hint ? `（${cause.hint}）` : ""}`);
        } else {
          setError(cause instanceof Error ? cause.message : "导入失败");
        }
      } finally {
        setBusy(false);
      }
    },
    [seatIfChosen, simplifyOnImport],
  );

  const importSearchModel = useCallback(
    async (result: SearchModelResult) => {
      setBusy(true);
      setError(null);
      try {
        const payload = await fetchModel({ source: result.source, id: result.id });
        if (!payload.ok || !payload.dataBase64 || !payload.filename) {
          setError(payload.error ?? "模型下载失败");
          return;
        }
        const bytes = Uint8Array.from(atob(payload.dataBase64), (char) => char.charCodeAt(0));
        const file = new File([bytes], payload.filename, { type: "model/gltf-binary" });
        const parsed = await parseFile(file, { simplify: simplifyOnImport });
        const previous = getWorkbench().assembly;
        const next = previous
          ? appendAssemblyPart(previous, {
              fileName: payload.filename ?? result.title,
              format: "glb",
              mesh: {
                positions: parsed.parts[0].canonicalMesh.positions,
                indices: parsed.parts[0].canonicalMesh.indices,
              },
            })
          : parsed;
        setWorkbenchAssembly(seatIfChosen(next), "import");
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "模型导入失败");
      } finally {
        setBusy(false);
      }
    },
    [seatIfChosen, simplifyOnImport],
  );

  const handleDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      setDragActive(false);
      const searchPayload = event.dataTransfer.getData(SEARCH_MIME);
      if (searchPayload) {
        try {
          const result = JSON.parse(searchPayload) as SearchModelResult;
          if (result.kind === "model") void importSearchModel(result);
        } catch {
          setError("拖入的搜索结果无效");
        }
        return;
      }
      const file = event.dataTransfer.files?.[0];
      if (file) void loadFile(file);
    },
    [importSearchModel, loadFile],
  );

  const handleDragOver = useCallback((event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setDragActive(true);
  }, []);

  const part = assembly?.parts[0] ?? null;
  const fileName = fileNameOf(part);
  const processed = describeProcessedPart(part);
  const sizeMm = part
    ? ([
        part.canonicalMesh.boundsMm.maxMm[0] - part.canonicalMesh.boundsMm.minMm[0],
        part.canonicalMesh.boundsMm.maxMm[1] - part.canonicalMesh.boundsMm.minMm[1],
        part.canonicalMesh.boundsMm.maxMm[2] - part.canonicalMesh.boundsMm.minMm[2],
      ] as const)
    : null;
  // 单位混淆只对单件导入给建议：多件装配里逐件换算容易误伤
  const unitFix = useMemo(() => {
    if (!assembly || assembly.parts.length !== 1) return null;
    return suggestUnitFix(Math.max(...partSizeMm(assembly.parts[0])));
  }, [assembly]);

  function applyUnitFactor(factor: number) {
    if (!assembly || assembly.parts.length !== 1) return;
    applyWorkbenchEdit(
      scaleAssemblyPart(assembly, assembly.parts[0].id, factor),
      origin,
    );
  }

  // 拖拽松手才烘焙一次：读最新 store，不用拖拽开始时的旧装配
  const movePart = useCallback((partId: string, deltaMm: Vec3) => {
    const current = getWorkbench();
    if (!current.assembly) return;
    try {
      applyWorkbenchEdit(translateAssemblyPart(current.assembly, partId, deltaMm), current.origin);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "摆放失败");
    }
  }, []);

  const status: DevStatusItem[] = [
    { label: "FILE", value: fileName ?? "—" },
    {
      label: "MESH",
      value: part ? `${part.canonicalMesh.triangleCount} TRI · ${part.volumeCm3.toFixed(2)} CM³` : "—",
    },
    {
      label: "BBOX",
      value: sizeMm
        ? `${sizeMm[0].toFixed(1)} × ${sizeMm[1].toFixed(1)} × ${sizeMm[2].toFixed(1)} MM`
        : "—",
    },
    { label: "BOTTOM", value: part ? `${partBottomZMm(part).toFixed(1)} MM` : "—" },
    { label: "BED", value: "220 × 220 MM" },
  ];

  return (
    <DevShell
      title="导入"
      actions={
        <>
          {assembly && sizeMm ? (
            <AskAiButton
              label="让 AI 评估"
              className="h-8 px-3.5"
              prompt={`我导入了 ${fileName ?? "一个零件"}，快照里有它的包围盒（约 ${sizeMm[0].toFixed(1)} × ${sizeMm[1].toFixed(1)} × ${sizeMm[2].toFixed(1)} mm）和面数。按 220×220 热床评估：能不能直接打印、要不要旋转或拆分摆放、有没有明显薄壁风险。只依据快照数据判断，不要编造几何细节。`}
            />
          ) : null}
          <ToolButton onClick={() => setSearchOpen(true)} disabled={busy}>
            搜模型
          </ToolButton>
          <ToolButton onClick={() => fileInputRef.current?.click()} disabled={busy}>
            {busy ? "解析中…" : "选择文件"}
          </ToolButton>
          <input
            ref={fileInputRef}
            type="file"
            accept={ACCEPTED_EXTENSIONS.join(",")}
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void loadFile(file);
              event.target.value = "";
            }}
          />
        </>
      }
      status={status}
    >
      <div className="flex h-full min-h-0 flex-col p-3 lg:p-5">
        <div
          className={`relative min-h-0 flex-1 overflow-hidden rounded-kerf-2xl border bg-kerf-card transition ${
            dragActive ? "border-kerf-accent" : "border-kerf-line"
          }`}
          onDrop={handleDrop}
          onDragOver={handleDragOver}
          onDragLeave={() => setDragActive(false)}
        >
          {!hydrated ? (
            <div className="flex h-full items-center justify-center">
              <p className="kerf-mono text-[11px] text-kerf-faint">正在恢复项目…</p>
            </div>
          ) : assembly ? (
            <AssemblyViewer
              assembly={assembly}
              enableControls
              initialView="focus"
              showViewControls
              selectedPartId={selectedPartId ?? assembly.parts[0]?.id ?? null}
              onSelectPart={setSelectedPartId}
              onMovePart={movePart}
            />
          ) : (
            <div className="flex h-full items-center justify-center p-6">
              <div className="w-full max-w-[500px] text-center">
                <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-kerf-xl border border-kerf-line bg-kerf-alt/60 text-kerf-muted">
                  <IconImport className="h-5 w-5" />
                </span>
                <p className="kerf-mono mt-4 text-[9px] tracking-[0.18em] text-kerf-faint">第 1 步 · 导入</p>
                <p className="mt-1.5 text-[22px] font-semibold tracking-tight text-kerf-fg">
                  把一个零件带进项目
                </p>
                <p className="mx-auto mt-2 max-w-[400px] text-[12.5px] leading-6 text-kerf-muted">
                  Kerf 把 3D 模型做成能打印的东西：检查尺寸 → 切片出 G-code → 整理采购清单。
                </p>
                <p className="mx-auto mt-1 max-w-[400px] text-[11.5px] leading-5 text-kerf-faint">
                  拖到窗口任意位置，或选择文件。STL/OBJ/PLY/OFF 按 mm 读取，GLB 从米换算。
                </p>
                <div className="mt-5 flex flex-wrap justify-center gap-2">
                  <ToolButton
                    variant="primary"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={busy}
                  >
                    {busy ? "解析中…" : "选择文件"}
                  </ToolButton>
                  <ToolLink href="/dev/model?example=1">没有模型？用示例走一遍</ToolLink>
                </div>
                <p className="kerf-mono mt-4 text-[10px] leading-5 text-kerf-faint">
                  示例是一个手机支架，参数可改，能走完整条流程。
                </p>
              </div>
            </div>
          )}

          {assembly && fileName ? (
            <div className="pointer-events-none absolute left-4 top-4 flex max-w-[60%] items-center gap-1.5 rounded-full border border-kerf-line bg-kerf-card/70 px-2.5 py-1 shadow-lg shadow-black/20 backdrop-blur-md">
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-kerf-accent" />
              <span className="kerf-mono truncate text-[10px] text-kerf-muted">{fileName}</span>
            </div>
          ) : null}

          {assembly ? (
            <div className="pointer-events-none absolute right-4 top-4 rounded-full border border-kerf-line bg-kerf-card/70 px-2.5 py-1 shadow-lg shadow-black/20 backdrop-blur-md">
              <span className="kerf-mono text-[9px] text-kerf-faint">Ctrl+I 让 AI 检查</span>
            </div>
          ) : null}

          {assembly ? <PlacementTools selectedPartId={selectedPartId} /> : null}

          {assembly && part && sizeMm ? (
            <div className="pointer-events-none absolute bottom-4 left-4 rounded-kerf-lg border border-kerf-line bg-kerf-card/70 px-4 py-3 shadow-lg shadow-black/20 backdrop-blur-md">
              <p className="kerf-mono text-[9px] tracking-[0.18em] text-kerf-faint">BOUNDING BOX</p>
              <p className="kerf-mono mt-1 text-sm text-kerf-fg">
                {sizeMm[0].toFixed(1)} × {sizeMm[1].toFixed(1)} × {sizeMm[2].toFixed(1)} mm
              </p>
              <p className="kerf-mono mt-1 text-[10px] text-kerf-muted">
                {part.canonicalMesh.triangleCount.toLocaleString("zh-CN")} TRI ·{" "}
                {part.volumeCm3.toFixed(2)} CM³
              </p>
            </div>
          ) : null}

          {unitFix ? (
            <div className="absolute bottom-4 right-4 max-w-[320px] rounded-kerf-lg border border-kerf-line bg-kerf-card/90 px-3.5 py-3 shadow-lg shadow-black/25 backdrop-blur-md">
              <p className="kerf-mono text-[9px] tracking-[0.18em] text-kerf-faint">尺寸检查</p>
              <p className="mt-1 text-[11px] leading-5 text-kerf-fg">{unitFix.text}</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {unitFix.options.map((option) => (
                  <button
                    key={option.label}
                    type="button"
                    onClick={() => applyUnitFactor(option.factor)}
                    className="kerf-mono rounded-kerf-sm border border-kerf-line px-2 py-1 text-[10px] text-kerf-muted transition duration-[140ms] hover:border-kerf-line-strong hover:bg-kerf-hover hover:text-kerf-fg active:scale-[.97] active:duration-[90ms]"
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {dragActive ? (
            <div className="pointer-events-none absolute inset-4 flex items-center justify-center rounded-kerf-xl border border-kerf-accent bg-kerf-accent-soft">
              <p className="kerf-mono rounded-full bg-kerf-card/90 px-4 py-2 text-[11px] tracking-[0.18em] text-kerf-accent shadow-lg shadow-black/20 backdrop-blur-md">
                DROP TO IMPORT
              </p>
            </div>
          ) : null}

          {error ? (
            <div className="absolute inset-x-4 bottom-4 rounded-kerf-lg border border-kerf-danger/40 bg-kerf-card/95 px-3.5 py-3 shadow-lg shadow-black/20 backdrop-blur-md">
              <p className="kerf-mono text-[9px] tracking-[0.18em] text-kerf-danger">IMPORT FAILED</p>
              <p className="mt-1 text-xs leading-5 text-kerf-fg">{error}</p>
              <div className="mt-2.5">
                <AskAiButton
                  label="让 AI 看看"
                  prompt={`我导入 ${fileName ?? "一个文件"} 失败：${error}。这是格式不支持、单位搞错了，还是网格本身有问题？给出可行的下一步：换成哪种格式导入，或用 search_models 找现成的替代模型。`}
                />
              </div>
            </div>
          ) : null}
        </div>

        <div className="mt-3 flex shrink-0 flex-wrap items-center gap-x-5 gap-y-2 rounded-kerf-lg border border-kerf-line bg-kerf-card px-3.5 py-2.5">
          <label className="flex cursor-pointer items-center gap-2 text-[11px] text-kerf-muted transition-colors duration-[140ms] hover:text-kerf-fg">
            <input
              type="checkbox"
              checked={seatOnImport}
              onChange={(event) => setSeatOnImport(event.target.checked)}
              className="h-3 w-3 shrink-0 accent-kerf-accent"
            />
            导入时垫底到 Z=0
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-[11px] text-kerf-muted transition-colors duration-[140ms] hover:text-kerf-fg">
            <input
              type="checkbox"
              checked={simplifyOnImport}
              onChange={(event) => setSimplifyOnImport(event.target.checked)}
              className="h-3 w-3 shrink-0 accent-kerf-accent"
            />
            超过 {SIMPLIFY_THRESHOLD_TRIANGLES.toLocaleString("zh-CN")} 面自动减面到{" "}
            {Math.round(SIMPLIFY_TARGET_RATIO * 100)}%
          </label>
          <span className="kerf-mono ml-auto text-[10px] text-kerf-faint">开关只影响之后的导入</span>
          {processed ? (
            <p className="kerf-mono w-full border-t border-kerf-line/70 pt-2 text-[10px] text-kerf-muted">
              处理记录 · {processed}
            </p>
          ) : null}
        </div>

        <ModelSearch
          open={searchOpen}
          onClose={() => setSearchOpen(false)}
          onImportModel={(result) => void importSearchModel(result)}
        />
      </div>
    </DevShell>
  );
}
