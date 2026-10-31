"use client";

import dynamic from "next/dynamic";
import { useCallback, useRef, useState, type DragEvent } from "react";
import DevShell, { ToolButton, type DevStatusItem } from "@/components/shell/DevShell";
import { ImportError, parseFile } from "@/lib/importers";
import type { Assembly } from "@/lib/ir/types";

const AssemblyViewer = dynamic(() => import("@/components/viewport/AssemblyViewer"), {
  ssr: false,
  loading: () => (
    <div className="kerf-mono flex h-full items-center justify-center text-[11px] text-neutral-500">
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
  const fileInputRef = useRef<HTMLInputElement>(null);

  const loadFile = useCallback(async (file: File) => {
    setBusy(true);
    setError(null);
    try {
      const next = await parseFile(file);
      console.log("[kerf] imported assembly", next);
      setAssembly(next);
      setFileName(file.name);
    } catch (cause) {
      setAssembly(null);
      setFileName(null);
      if (cause instanceof ImportError) {
        setError(`${cause.message}${cause.hint ? `（${cause.hint}）` : ""}`);
      } else {
        setError(cause instanceof Error ? cause.message : "导入失败");
      }
    } finally {
      setBusy(false);
    }
  }, []);

  const handleDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      setDragActive(false);
      const file = event.dataTransfer.files?.[0];
      if (file) void loadFile(file);
    },
    [loadFile],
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
          <ToolButton onClick={() => fileInputRef.current?.click()} disabled={busy}>
            {busy ? "解析中…" : "选择文件"}
          </ToolButton>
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
      <div
        className="relative h-full"
        onDrop={handleDrop}
        onDragOver={handleDragOver}
        onDragLeave={() => setDragActive(false)}
      >
        {assembly ? (
          <AssemblyViewer assembly={assembly} enableControls />
        ) : (
          <div className="flex h-full items-center justify-center p-8">
            <div className="w-full max-w-md border border-dashed border-neutral-800 p-10 text-center">
              <p className="text-sm text-white">把 STL 或 GLB 拖到这里</p>
              <p className="mt-2 text-xs leading-5 text-neutral-500">
                也可以点右上角「选择文件」。STL 按 mm 原样导入，GLB 从米换算为 mm。
              </p>
            </div>
          </div>
        )}

        {assembly && part && sizeMm ? (
          <div className="pointer-events-none absolute bottom-4 left-4 border border-neutral-800 bg-black px-4 py-3">
            <p className="kerf-mono text-[9px] tracking-[0.18em] text-neutral-600">BOUNDING BOX</p>
            <p className="kerf-mono mt-1 text-sm text-white">
              {sizeMm[0].toFixed(1)} × {sizeMm[1].toFixed(1)} × {sizeMm[2].toFixed(1)} mm
            </p>
            <p className="kerf-mono mt-1 text-[10px] text-neutral-500">
              {part.canonicalMesh.triangleCount.toLocaleString("zh-CN")} TRI ·{" "}
              {part.volumeCm3.toFixed(2)} CM³
            </p>
          </div>
        ) : null}

        {dragActive ? (
          <div className="pointer-events-none absolute inset-4 flex items-center justify-center border border-white">
            <p className="kerf-mono bg-black px-4 py-2 text-[11px] tracking-[0.18em] text-white">
              DROP TO IMPORT
            </p>
          </div>
        ) : null}

        {error ? (
          <div className="absolute inset-x-4 bottom-4 border border-neutral-800 bg-black px-4 py-3">
            <p className="kerf-mono text-[9px] tracking-[0.18em] text-red-400">IMPORT FAILED</p>
            <p className="mt-1 text-xs leading-5 text-neutral-100">{error}</p>
          </div>
        ) : null}
      </div>
    </DevShell>
  );
}
