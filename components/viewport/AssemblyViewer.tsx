"use client";

import { OrbitControls } from "@react-three/drei";
import { Canvas, useThree, type ThreeEvent } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import type { Assembly, Instance, Part, Vec3 } from "@/lib/ir/types";
import { useTheme } from "@/lib/theme";

const BED_SIZE_MM = 220;
const BED_CENTER_MM = BED_SIZE_MM / 2;
/** 爆炸系数 1.0 时零件从装配中心向外推开的最大距离（mm） */
const EXPLODE_MAX_MM = 80;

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
}

function partCenterMm(part: Part): Vec3 {
  const bounds = part.canonicalMesh.boundsMm;
  return [
    (bounds.minMm[0] + bounds.maxMm[0]) / 2,
    (bounds.minMm[1] + bounds.maxMm[1]) / 2,
    (bounds.minMm[2] + bounds.maxMm[2]) / 2,
  ];
}

export default function AssemblyViewer({
  assembly,
  enableControls = false,
  exploded = 0,
  bomNumbers,
  selectedPartId,
  onSelectPart,
  onMovePart,
}: AssemblyViewerProps) {
  const theme = useTheme();
  const dark = theme === "dark";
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

  return (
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
        <OrbitControls makeDefault target={[BED_CENTER_MM, BED_CENTER_MM, 0]} enableDamping />
      )}
    </Canvas>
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
