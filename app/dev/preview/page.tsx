"use client";

import dynamic from "next/dynamic";
import { useCallback, useRef, useState, type DragEvent } from "react";
import ModelSearch from "@/components/search/ModelSearch";
import DevShell, { ToolButton, ToolLink, type DevStatusItem } from "@/components/shell/DevShell";
import { IconImport } from "@/components/shell/icons";
import { ImportError, parseFile } from "@/lib/importers";
import { appendAssemblyPart } from "@/lib/importers/common";
import type { Assembly } from "@/lib/ir/types";
import { fetchModel } from "@/lib/sidecar/client";
import type { SearchModelResult } from "@/lib/sidecar/types";
import { setWorkbenchAssembly, setWorkbenchScad } from "@/lib/workbench";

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
      eyebrow="P0 · STL / GLB"
      actions={
        <>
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
            accept=".stl,.glb"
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
                  把 STL 或 GLB 拖到窗口任意位置。STL 按 mm 原样导入，GLB 从米换算为 mm。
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
                  {["cube-10mm.stl", "cube-10mm.glb"].map((sample) => (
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
            <div className="pointer-events-none absolute left-4 top-4 flex max-w-[60%] items-center gap-1.5 rounded-full border border-kerf-line bg-kerf-card/90 px-2.5 py-1 backdrop-blur">
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-kerf-accent" />
              <span className="kerf-mono truncate text-[10px] text-kerf-muted">{fileName}</span>
            </div>
          ) : null}

          {assembly ? (
            <div className="pointer-events-none absolute right-4 top-4 rounded-full border border-kerf-line bg-kerf-card/90 px-2.5 py-1 backdrop-blur">
              <span className="kerf-mono text-[9px] text-kerf-faint">Ctrl+I 让 AI 检查</span>
            </div>
          ) : null}

          {assembly && part && sizeMm ? (
            <div className="pointer-events-none absolute bottom-4 left-4 rounded-kerf-lg border border-kerf-line bg-kerf-card/90 px-4 py-3 backdrop-blur">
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
              <p className="kerf-mono rounded-full bg-kerf-card px-4 py-2 text-[11px] tracking-[0.18em] text-kerf-accent">
                DROP TO IMPORT
              </p>
            </div>
          ) : null}

          {error ? (
            <div className="absolute inset-x-4 bottom-4 rounded-kerf-lg border border-kerf-danger/40 bg-kerf-card px-3.5 py-3">
              <p className="kerf-mono text-[9px] tracking-[0.18em] text-kerf-danger">IMPORT FAILED</p>
              <p className="mt-1 text-xs leading-5 text-kerf-fg">{error}</p>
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
