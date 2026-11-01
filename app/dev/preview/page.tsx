"use client";

import dynamic from "next/dynamic";
import { useCallback, useRef, useState, type DragEvent } from "react";
import AskAiButton from "@/components/ai/AskAiButton";
import ModelSearch from "@/components/search/ModelSearch";
import DevShell, { ToolButton, ToolLink, type DevStatusItem } from "@/components/shell/DevShell";
import { IconImport } from "@/components/shell/icons";
import { ACCEPTED_EXTENSIONS, ImportError, parseFile } from "@/lib/importers";
import { appendAssemblyPart } from "@/lib/importers/common";
import type { Assembly } from "@/lib/ir/types";
import { fetchModel } from "@/lib/sidecar/client";
import type { SearchModelResult } from "@/lib/sidecar/types";
import { setWorkbenchAssembly, setWorkbenchScad, useWorkbenchUi } from "@/lib/workbench";

const SEARCH_MIME = "application/x-kerf-search";

const AssemblyViewer = dynamic(() => import("@/components/viewport/AssemblyViewer"), {
  ssr: false,
  loading: () => (
    <div className="kerf-mono flex h-full items-center justify-center text-[11px] text-kerf-muted">
      正在加载 3D 视口…
    </div>
  ),
});

export default function PreviewPage() {
  const [assembly, setAssembly] = useState<Assembly | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useWorkbenchUi({
    page: "preview",
    phase: busy ? "parsing" : assembly ? "ready" : "empty",
    renderError: error,
  });

  const loadFile = useCallback(async (file: File) => {
    setBusy(true);
    setError(null);
    try {
      const next = await parseFile(file);
      console.log("[kerf] imported assembly", next);
      setAssembly(next);
      setFileName(file.name);
      setWorkbenchAssembly(next, "import");
      setWorkbenchScad(null);
    } catch (cause) {
      setAssembly(null);
      setFileName(null);
      setWorkbenchAssembly(null);
      if (cause instanceof ImportError) {
        setError(`${cause.message}${cause.hint ? `（${cause.hint}）` : ""}`);
      } else {
        setError(cause instanceof Error ? cause.message : "导入失败");
      }
    } finally {
      setBusy(false);
    }
  }, []);

  const importSearchModel = useCallback(async (result: SearchModelResult) => {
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
      const parsed = await parseFile(file);
      setAssembly((previous) => {
        if (!previous) {
          setWorkbenchAssembly(parsed, "import");
          return parsed;
        }
        const merged = appendAssemblyPart(previous, {
          fileName: payload.filename ?? result.title,
          format: "glb",
          mesh: {
            positions: parsed.parts[0].canonicalMesh.positions,
            indices: parsed.parts[0].canonicalMesh.indices,
          },
        });
        setWorkbenchAssembly(merged, "import");
        return merged;
      });
      setFileName((previous) => previous ?? payload.filename ?? result.title);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "模型导入失败");
    } finally {
      setBusy(false);
    }
  }, []);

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
  const sizeMm = part
    ? ([
        part.canonicalMesh.boundsMm.maxMm[0] - part.canonicalMesh.boundsMm.minMm[0],
        part.canonicalMesh.boundsMm.maxMm[1] - part.canonicalMesh.boundsMm.minMm[1],
        part.canonicalMesh.boundsMm.maxMm[2] - part.canonicalMesh.boundsMm.minMm[2],
      ] as const)
    : null;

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
    { label: "BED", value: "220 × 220 MM" },
  ];

  return (
    <DevShell
      title="导入预览"
      eyebrow="STL · GLB · OBJ · PLY · OFF"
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
          {assembly ? (
            <ToolLink href="/dev/print" variant="primary">
              去打印
            </ToolLink>
          ) : null}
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
          {assembly ? (
            <AssemblyViewer assembly={assembly} enableControls />
          ) : (
            <div className="flex h-full items-center justify-center p-6">
              <div className="w-full max-w-[460px] text-center">
                <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-kerf-xl border border-kerf-line bg-kerf-alt/60 text-kerf-muted">
                  <IconImport className="h-5 w-5" />
                </span>
                <p className="mt-5 text-[22px] font-semibold tracking-tight text-kerf-fg">
                  导入一个零件
                </p>
                <p className="mx-auto mt-2 max-w-[340px] text-[12.5px] leading-6 text-kerf-muted">
                  把网格拖到窗口任意位置。STL/OBJ/PLY/OFF 按 mm 原样导入，GLB 从米换算为 mm。
                </p>
                <div className="mt-5 flex justify-center">
                  <ToolButton
                    variant="primary"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={busy}
                  >
                    {busy ? "解析中…" : "选择文件"}
                  </ToolButton>
                </div>
                <div className="mt-4 flex flex-wrap items-center justify-center gap-1.5">
                  {["cube-10mm.stl", "cube-10mm.glb", "cube-10mm.obj", "cube-10mm.ply", "cube-10mm.off"].map((sample) => (
                    <span
                      key={sample}
                      className="kerf-mono rounded-full border border-kerf-line bg-kerf-bg px-2.5 py-1 text-[9px] text-kerf-faint"
                    >
                      samples/{sample}
                    </span>
                  ))}
                </div>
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

        <ModelSearch
          open={searchOpen}
          onClose={() => setSearchOpen(false)}
          onImportModel={(result) => void importSearchModel(result)}
        />
      </div>
    </DevShell>
  );
}
