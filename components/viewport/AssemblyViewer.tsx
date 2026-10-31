"use client";

import { OrbitControls } from "@react-three/drei";
import { Canvas } from "@react-three/fiber";
import { useEffect, useMemo } from "react";
import * as THREE from "three";
import type { Assembly, Instance, Part } from "@/lib/ir/types";
import { useTheme } from "@/lib/theme";

const BED_SIZE_MM = 220;
const BED_CENTER_MM = BED_SIZE_MM / 2;

export interface AssemblyViewerProps {
  /** 只渲染，不修改 Assembly */
  assembly: Assembly;
  /** 默认零交互；dev 预览页显式打开 OrbitControls */
  enableControls?: boolean;
}

export default function AssemblyViewer({ assembly, enableControls = false }: AssemblyViewerProps) {
  const theme = useTheme();
  const dark = theme === "dark";
  const partById = useMemo(
    () => new Map(assembly.parts.map((part) => [part.id, part])),
    [assembly.parts],
  );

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

      {assembly.instances.map((instance) => {
        const part = partById.get(instance.partId);
        if (!part) return null;
        const color =
          part.material.id === "unassigned"
            ? dark
              ? "#d4d4d4"
              : "#8f8f8f"
            : part.material.colorHex;
        return (
          <PartMesh
            key={instance.id}
            part={part}
            color={color}
            transform={instance.transform}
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
}: {
  part: Part;
  color: string;
  transform: Instance["transform"];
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

  // DECISION: P0 每个 Instance 只渲染一次；qty 仅用于 BOM，不做自动排布
  return (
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
  );
}
