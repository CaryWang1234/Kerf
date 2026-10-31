"use client";

import { Html, OrbitControls } from "@react-three/drei";
import { Canvas } from "@react-three/fiber";
import { useEffect, useMemo } from "react";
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
      camera={{ position: [BED_CENTER_MM, -260, 210], fov: 42, near: 1, far: 5000 }}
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
            // 稳定 key：重建装配时就地复用 PartMesh，避免 drei Html 反复卸载
            // （Html 的二级 root 清理在 React 19 下会抛 removeChild）
            key={`${part.name}#${index}`}
            part={part}
            color={color}
            transform={instance.transform}
            explodeOffset={explodeOffsets.get(part.id)}
            badge={rowNo != null ? { no: rowNo, dark } : null}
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
}: {
  part: Part;
  color: string;
  transform: Instance["transform"];
  explodeOffset?: Vec3;
  badge?: { no: number; dark: boolean } | null;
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

  // DECISION: P0 每个 Instance 只渲染一次；qty 仅用于 BOM，不做自动排布
  return (
    <group position={explodeOffset ?? [0, 0, 0]}>
      <group matrix={matrix} matrixAutoUpdate={false}>
        <mesh geometry={geometry}>
          <meshStandardMaterial
            color={color}
            flatShading
            roughness={0.72}
            metalness={0.04}
          />
        </mesh>
      </group>
      {badge ? (
        <Html position={[bounds.maxMm[0] - 4, bounds.minMm[1] + 4, badgeZ]} center={false} zIndexRange={[10, 0]}>
          <span
            className="kerf-mono flex h-5 min-w-5 items-center justify-center rounded-full border px-1 text-[10px] font-medium leading-none"
            style={{
              background: badge.dark ? "#ffffff" : "#111111",
              color: badge.dark ? "#111111" : "#ffffff",
              borderColor: badge.dark ? "#ffffff" : "#111111",
            }}
          >
            {badge.no}
          </span>
        </Html>
      ) : null}
    </group>
  );
}
