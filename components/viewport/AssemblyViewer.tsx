"use client";

import { OrbitControls } from "@react-three/drei";
import { Canvas, useThree, type ThreeEvent } from "@react-three/fiber";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import type { Assembly, Instance, Part, Vec3 } from "@/lib/ir/types";
import { useTheme } from "@/lib/theme";

const BED_SIZE_MM = 220;
const BED_CENTER_MM = BED_SIZE_MM / 2;
/** 爆炸系数 1.0 时零件从装配中心向外推开的最大距离（mm） */
const EXPLODE_MAX_MM = 80;

type ViewKind = "focus" | "bed" | "top" | "zoom";
type ViewCommand = { kind: ViewKind; nonce: number; factor?: number };
type OrbitControlsState = {
  target: THREE.Vector3;
  update: () => void;
  enabled: boolean;
};

export interface AssemblyViewerProps {
  /** 只渲染，不修改 Assembly */
  assembly: Assembly;
  /** 默认零交互；dev 预览页显式打开 OrbitControls */
  enableControls?: boolean;
  /** 爆炸系数 0-1；0 = 原位 */
  exploded?: number;
  /** BOM 序号标注：partId → 行号（需打印区块，与导出 PDF 行号一致）；null 关闭 */
  bomNumbers?: Record<string, number> | null;
  /** 摆放模式：提供 onMovePart 后零件可点选、可沿床面拖拽 */
  selectedPartId?: string | null;
  onSelectPart?: (partId: string) => void;
  /** 拖拽松手时回调一次（mm，XY 平面）；拖拽中只动视觉，不写回 IR */
  onMovePart?: (partId: string, deltaMm: Vec3) => void;
  /** 首次挂载/装配零件变化时的默认视角 */
  initialView?: "bed" | "focus";
  /** 显示聚焦、热床、顶视与缩放控件 */
  showViewControls?: boolean;
}

function partCenterMm(part: Part): Vec3 {
  const bounds = part.canonicalMesh.boundsMm;
  return [
    (bounds.minMm[0] + bounds.maxMm[0]) / 2,
    (bounds.minMm[1] + bounds.maxMm[1]) / 2,
    (bounds.minMm[2] + bounds.maxMm[2]) / 2,
  ];
}

function selectedBounds(assembly: Assembly, selectedPartId?: string | null): THREE.Box3 | null {
  const box = new THREE.Box3();
  for (const instance of assembly.instances) {
    if (selectedPartId && instance.partId !== selectedPartId) continue;
    const part = assembly.parts.find((candidate) => candidate.id === instance.partId);
    if (!part) continue;
    const bounds = part.canonicalMesh.boundsMm;
    const partBox = new THREE.Box3(
      new THREE.Vector3(...bounds.minMm),
      new THREE.Vector3(...bounds.maxMm),
    ).applyMatrix4(new THREE.Matrix4().fromArray(instance.transform));
    box.union(partBox);
  }
  return box.isEmpty() ? null : box;
}

function fitDistance(size: THREE.Vector3, camera: THREE.PerspectiveCamera): number {
  const radius = Math.hypot(size.x, size.y, size.z) / 2;
  const halfVertical = THREE.MathUtils.degToRad(camera.fov) / 2;
  const halfHorizontal = Math.atan(Math.tan(halfVertical) * camera.aspect);
  return (radius / Math.sin(Math.min(halfVertical, halfHorizontal))) * 1.15;
}

function CameraController({ command, bounds }: { command: ViewCommand | null; bounds: THREE.Box3 | null }) {
  const camera = useThree((state) => state.camera);
  const controls = useThree((state) => state.controls) as OrbitControlsState | null;
  const boundsRef = useRef(bounds);
  boundsRef.current = bounds;

  useEffect(() => {
    if (!command || !controls) return;
    const perspective = camera as THREE.PerspectiveCamera;
    const target = controls.target.clone();
    const direction = camera.position.clone().sub(target).normalize();

    if (command.kind === "focus" && boundsRef.current) {
      const box = boundsRef.current;
      const center = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());
      const distance = fitDistance(size, perspective);
      if (direction.lengthSq() < 0.01 || Math.abs(direction.z) > 0.95) direction.set(0, -1, 0.8).normalize();
      camera.up.set(0, 0, 1);
      camera.position.copy(center).addScaledVector(direction, Math.max(distance, 0.2));
      controls.target.copy(center);
      perspective.near = Math.max(0.001, distance / 1000);
      perspective.far = Math.max(5000, distance * 100);
      perspective.updateProjectionMatrix();
      camera.lookAt(center);
    } else if (command.kind === "bed") {
      camera.up.set(0, 0, 1);
      camera.position.set(BED_CENTER_MM, -305, 245);
      controls.target.set(BED_CENTER_MM, BED_CENTER_MM, 0);
      perspective.near = 1;
      perspective.far = 5000;
      perspective.updateProjectionMatrix();
      camera.lookAt(controls.target);
    } else if (command.kind === "top" && boundsRef.current) {
      const box = boundsRef.current;
      const center = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());
      const distance = fitDistance(size, perspective);
      camera.up.set(0, 1, 0);
      camera.position.copy(center).add(new THREE.Vector3(0, 0, Math.max(distance, 0.2)));
      controls.target.copy(center);
      perspective.near = Math.max(0.001, distance / 1000);
      perspective.far = Math.max(5000, distance * 100);
      perspective.updateProjectionMatrix();
      camera.lookAt(center);
    } else if (command.kind === "zoom") {
      const distance = camera.position.distanceTo(controls.target);
      const nextDistance = THREE.MathUtils.clamp(distance * (command.factor ?? 1), 0.1, 4000);
      camera.position.copy(controls.target).addScaledVector(direction, nextDistance);
      perspective.near = Math.max(0.001, nextDistance / 1000);
      perspective.far = Math.max(5000, nextDistance * 100);
      perspective.updateProjectionMatrix();
      camera.lookAt(controls.target);
    }
    controls.update();
  }, [camera, command, controls]);

  return null;
}

export default function AssemblyViewer({
  assembly,
  enableControls = false,
  exploded = 0,
  bomNumbers,
  selectedPartId,
  onSelectPart,
  onMovePart,
  initialView = "bed",
  showViewControls = false,
}: AssemblyViewerProps) {
  const theme = useTheme();
  const dark = theme === "dark";
  const [viewCommand, setViewCommand] = useState<ViewCommand | null>(null);
  const [activeView, setActiveView] = useState<"focus" | "bed" | "top" | null>(null);
  const commandSequence = useRef(0);
  const lastAutoViewKey = useRef("");
  const bounds = useMemo(
    () => selectedBounds(assembly, selectedPartId),
    [assembly, selectedPartId],
  );
  const partKey = assembly.parts.map((part) => part.id).join("|");
  const autoViewKey = useMemo(() => {
    if (!bounds) return partKey;
    const size = bounds.getSize(new THREE.Vector3());
    return `${partKey}:${size.x.toFixed(3)}:${size.y.toFixed(3)}:${size.z.toFixed(3)}`;
  }, [bounds, partKey]);
  const requestView = useCallback((kind: ViewKind, factor?: number) => {
    commandSequence.current += 1;
    setViewCommand({ kind, nonce: commandSequence.current, factor });
    if (kind === "zoom") setActiveView(null);
    else setActiveView(kind);
  }, []);

  useEffect(() => {
    if (initialView !== "focus" || !autoViewKey || lastAutoViewKey.current === autoViewKey) return;
    lastAutoViewKey.current = autoViewKey;
    requestView("focus");
  }, [autoViewKey, initialView, requestView]);

  useEffect(() => {
    if (!showViewControls) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
      const key = event.key.toLowerCase();
      if (key === "f") requestView("focus");
      else if (key === "b") requestView("bed");
      else if (key === "t") requestView("top");
      else if (key === "+" || key === "=") requestView("zoom", 0.8);
      else if (key === "-") requestView("zoom", 1.25);
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [requestView, showViewControls]);

  const partById = useMemo(
    () => new Map(assembly.parts.map((part) => [part.id, part])),
    [assembly.parts],
  );

  // 每个零件相对装配中心的爆炸偏移：沿中心连线方向推开
  const explodeOffsets = useMemo(() => {
    const centers = new Map<string, Vec3>();
    for (const part of assembly.parts) centers.set(part.id, partCenterMm(part));
    const center: Vec3 = [0, 0, 0];
    const centerCount = Math.max(1, assembly.parts.length);
    for (const part of assembly.parts) {
      const item = centers.get(part.id);
      if (!item) continue;
      center[0] += item[0] / centerCount;
      center[1] += item[1] / centerCount;
      center[2] += item[2] / centerCount;
    }
    const offsets = new Map<string, Vec3>();
    if (exploded <= 0) return offsets;
    const distance = exploded * EXPLODE_MAX_MM;
    for (const part of assembly.parts) {
      const item = centers.get(part.id);
      if (!item) continue;
      const direction = [item[0] - center[0], item[1] - center[1], item[2] - center[2]];
      const length = Math.hypot(...direction);
      // 与中心重合的零件沿 Z 轴向上弹开，避免原地不动
      offsets.set(
        part.id,
        length > 0.01
          ? [(direction[0] / length) * distance, (direction[1] / length) * distance, (direction[2] / length) * distance]
          : [0, 0, distance],
      );
    }
    return offsets;
  }, [assembly.instances, assembly.parts, exploded]);

  const viewButtonClass = (active: boolean) =>
    `kerf-mono h-7 rounded-kerf-sm border px-2 text-[10px] transition duration-[140ms] active:scale-[.95] active:duration-[90ms] ${
      active
        ? "border-kerf-accent bg-kerf-accent-soft text-kerf-accent"
        : "border-kerf-line bg-kerf-card/90 text-kerf-muted hover:border-kerf-line-strong hover:bg-kerf-hover hover:text-kerf-fg"
    }`;

  return (
    <div className="relative h-full min-h-0 w-full">
      <Canvas
        dpr={[1, 2]}
        camera={{ position: [BED_CENTER_MM, -305, 245], fov: 42, near: 1, far: 5000 }}
        gl={{ antialias: true }}
        style={{ width: "100%", height: "100%" }}
        onCreated={({ camera }) => {
          // IR 是 Z-up；three 默认 Y-up，必须显式设定相机 up
          camera.up.set(0, 0, 1);
          camera.lookAt(BED_CENTER_MM, BED_CENTER_MM, 0);
        }}
      >
      <color attach="background" args={[dark ? "#000000" : "#ffffff"]} />
      <ambientLight intensity={dark ? 0.7 : 0.85} />
      <directionalLight
        position={[260, -180, 320]}
        intensity={dark ? 1.7 : 1.1}
      />
      <directionalLight
        position={[-180, 240, 160]}
        intensity={dark ? 0.55 : 0.4}
      />

      <PrintBed dark={dark} />
      <CameraController command={viewCommand} bounds={bounds} />

      {assembly.instances.map((instance, index) => {
        const part = partById.get(instance.partId);
        if (!part) return null;
        const color =
          part.material.id === "unassigned"
            ? dark
              ? "#d4d4d4"
              : "#8f8f8f"
            : part.material.colorHex;
        const rowNo = bomNumbers?.[part.id];
        return (
          <PartMesh
            // 稳定 key：重建装配时就地复用 PartMesh，避免反复重建几何与贴图
            key={`${part.name}#${index}`}
            part={part}
            color={color}
            transform={instance.transform}
            explodeOffset={explodeOffsets.get(part.id)}
            badge={rowNo != null ? { no: rowNo, dark } : null}
            selected={instance.partId === selectedPartId}
            onSelectPart={onSelectPart}
            onMovePart={onMovePart}
          />
        );
      })}

      {enableControls && (
        <OrbitControls
          makeDefault
          target={[BED_CENTER_MM, BED_CENTER_MM, 0]}
          enableDamping
          onStart={() => setActiveView(null)}
        />
      )}
      </Canvas>
      {showViewControls ? (
        <div
          className="absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-kerf-lg border border-kerf-line bg-kerf-card/90 p-1 shadow-lg shadow-black/20 backdrop-blur-md max-sm:bottom-20"
          role="group"
          aria-label="视角控制"
        >
          <button
            type="button"
            className={viewButtonClass(activeView === "focus")}
            title="聚焦当前零件 (F)"
            aria-pressed={activeView === "focus"}
            onClick={() => requestView("focus")}
          >
            聚焦零件
          </button>
          <button
            type="button"
            className={viewButtonClass(activeView === "bed")}
            title="显示整张热床 (B)"
            aria-pressed={activeView === "bed"}
            onClick={() => requestView("bed")}
          >
            热床
          </button>
          <button
            type="button"
            className={viewButtonClass(activeView === "top")}
            title="顶视图 (T)"
            aria-pressed={activeView === "top"}
            onClick={() => requestView("top")}
          >
            顶视
          </button>
          <span className="mx-0.5 h-4 w-px bg-kerf-line" aria-hidden="true" />
          <button
            type="button"
            className={viewButtonClass(false)}
            title="缩小 (-)"
            aria-label="缩小"
            onClick={() => requestView("zoom", 1.25)}
          >
            −
          </button>
          <button
            type="button"
            className={viewButtonClass(false)}
            title="放大 (+)"
            aria-label="放大"
            onClick={() => requestView("zoom", 0.8)}
          >
            +
          </button>
        </div>
      ) : null}
    </div>
  );
}

function PrintBed({ dark }: { dark: boolean }) {
  return (
    <group>
      {/* 220×220 热床，原点在左前角 (0,0,0) */}
      <mesh position={[BED_CENTER_MM, BED_CENTER_MM, -0.15]}>
        <planeGeometry args={[BED_SIZE_MM, BED_SIZE_MM]} />
        <meshStandardMaterial
          color={dark ? "#050505" : "#f4f4f4"}
          roughness={0.98}
          metalness={0}
        />
      </mesh>
      {/* GridHelper 原生位于 XZ 平面，绕 X 轴转 90° 到 XY 平面 */}
      <gridHelper
        args={[
          BED_SIZE_MM,
          22,
          dark ? "#2a2a2a" : "#d4d4d4",
          dark ? "#161616" : "#e8e8e8",
        ]}
        position={[BED_CENTER_MM, BED_CENTER_MM, 0]}
        rotation={[Math.PI / 2, 0, 0]}
      />
    </group>
  );
}

function PartMesh({
  part,
  color,
  transform,
  explodeOffset,
  badge,
  selected = false,
  onSelectPart,
  onMovePart,
}: {
  part: Part;
  color: string;
  transform: Instance["transform"];
  explodeOffset?: Vec3;
  badge?: { no: number; dark: boolean } | null;
  selected?: boolean;
  onSelectPart?: (partId: string) => void;
  onMovePart?: (partId: string, deltaMm: Vec3) => void;
}) {
  const geometry = useMemo(() => {
    const next = new THREE.BufferGeometry();
    next.setAttribute("position", new THREE.BufferAttribute(part.canonicalMesh.positions, 3));
    next.setIndex(new THREE.BufferAttribute(part.canonicalMesh.indices, 1));
    next.computeVertexNormals();
    return next;
  }, [part]);

  useEffect(() => () => geometry.dispose(), [geometry]);

  const matrix = useMemo(() => new THREE.Matrix4().fromArray(transform), [transform]);
  const bounds = part.canonicalMesh.boundsMm;
  const badgeZ = bounds.maxMm[2];

  // 拖拽只改这里的视觉偏移；松手才由 onMovePart 烘进顶点（避免每帧重排大网格）
  const controls = useThree((state) => state.controls) as { enabled: boolean } | null;
  const gl = useThree((state) => state.gl);
  const bedPlane = useMemo(() => new THREE.Plane(new THREE.Vector3(0, 0, 1), 0), []);
  const dragStart = useRef<THREE.Vector3 | null>(null);
  const dragDelta = useRef<Vec3>([0, 0, 0]);
  const [dragOffset, setDragOffset] = useState<Vec3 | null>(null);

  useEffect(() => {
    gl.domElement.style.cursor = dragOffset ? "grabbing" : "";
    return () => {
      gl.domElement.style.cursor = "";
    };
  }, [dragOffset, gl]);

  function endDrag(event: ThreeEvent<PointerEvent>, commit: boolean) {
    if (!dragStart.current) return;
    dragStart.current = null;
    (event.target as Element).releasePointerCapture?.(event.pointerId);
    if (controls) controls.enabled = true;
    setDragOffset(null);
    const delta = dragDelta.current;
    if (commit && Math.hypot(delta[0], delta[1]) > 0.05) onMovePart?.(part.id, delta);
  }

  const offset: Vec3 = [
    (explodeOffset?.[0] ?? 0) + (dragOffset?.[0] ?? 0),
    (explodeOffset?.[1] ?? 0) + (dragOffset?.[1] ?? 0),
    (explodeOffset?.[2] ?? 0) + (dragOffset?.[2] ?? 0),
  ];

  // DECISION: P0 每个 Instance 只渲染一次；qty 仅用于 BOM，不做自动排布
  return (
    <group position={offset}>
      <group matrix={matrix} matrixAutoUpdate={false}>
        <mesh
          geometry={geometry}
          onPointerDown={
            onMovePart
              ? (event) => {
                  if (event.button !== 0) return;
                  event.stopPropagation();
                  onSelectPart?.(part.id);
                  const hit = new THREE.Vector3();
                  if (!event.ray.intersectPlane(bedPlane, hit)) return;
                  dragStart.current = hit;
                  dragDelta.current = [0, 0, 0];
                  (event.target as Element).setPointerCapture(event.pointerId);
                  if (controls) controls.enabled = false;
                  setDragOffset([0, 0, 0]);
                }
              : undefined
          }
          onPointerMove={
            onMovePart
              ? (event) => {
                  if (!dragStart.current) return;
                  const hit = new THREE.Vector3();
                  if (!event.ray.intersectPlane(bedPlane, hit)) return;
                  const delta: Vec3 = [hit.x - dragStart.current.x, hit.y - dragStart.current.y, 0];
                  dragDelta.current = delta;
                  setDragOffset(delta);
                }
              : undefined
          }
          onPointerUp={onMovePart ? (event) => endDrag(event, true) : undefined}
          onPointerCancel={onMovePart ? (event) => endDrag(event, false) : undefined}
        >
          <meshStandardMaterial
            color={color}
            emissive={selected ? "#f2c14e" : "#000000"}
            emissiveIntensity={selected ? 0.3 : 0}
            flatShading
            roughness={0.72}
            metalness={0.04}
          />
        </mesh>
      </group>
      {badge ? (
        <PartBadge
          no={badge.no}
          dark={badge.dark}
          position={[bounds.maxMm[0] - 4, bounds.minMm[1] + 4, badgeZ]}
        />
      ) : null}
    </group>
  );
}

/** 屏幕尺寸恒定的序号标；用贴图而不是 drei Html，避免二级 React root 在卸载时炸 removeChild */
const BADGE_SCALE = 0.024;

function PartBadge({ no, dark, position }: { no: number; dark: boolean; position: Vec3 }) {
  const texture = useMemo(() => {
    const size = 128;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      const bg = dark ? "#ffffff" : "#111111";
      const fg = dark ? "#111111" : "#ffffff";
      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.arc(size / 2, size / 2, size / 2 - 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.lineWidth = 4;
      ctx.strokeStyle = fg;
      ctx.stroke();
      ctx.fillStyle = fg;
      ctx.font = "600 62px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String(no), size / 2, size / 2 + 2);
    }
    const next = new THREE.CanvasTexture(canvas);
    next.colorSpace = THREE.SRGBColorSpace;
    next.anisotropy = 4;
    return next;
  }, [dark, no]);

  useEffect(() => () => texture.dispose(), [texture]);

  return (
    <sprite position={position} scale={BADGE_SCALE} renderOrder={10}>
      <spriteMaterial
        map={texture}
        sizeAttenuation={false}
        depthTest={false}
        depthWrite={false}
        transparent
      />
    </sprite>
  );
}
