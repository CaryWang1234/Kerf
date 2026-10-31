/**
 * Kerf 统一 IR —— 全项目唯一数据契约。
 *
 * ⚠️ 本文件按 CLAUDE.md §4 原定由人类手写；P0 阶段经用户明确授权由 AI 起草，
 *    待人工审阅定稿。定稿前，其它模块不得假设本文件之外的字段。
 *
 * 硬约束（CLAUDE.md §4）：
 *   1. 单位永远 mm，不做运行时单位换算
 *   2. 坐标系永远 Z-up，热床原点在左前角
 *   3. 任何输入必须先转 Assembly 才能进入下游
 *   4. 新增字段必须更新 Zod schema + 迁移脚本，且经人类确认
 */
import { z } from "zod";

/* ------------------------------------------------------------------ */
/* 基础几何                                                            */
/* ------------------------------------------------------------------ */

export const Vec3Schema = z.tuple([z.number(), z.number(), z.number()]);
export type Vec3 = z.infer<typeof Vec3Schema>;

/** 列主序 4×4 矩阵，与 three.js Matrix4.elements 布局一致 */
export const Mat4Schema = z.tuple([
  z.number(), z.number(), z.number(), z.number(),
  z.number(), z.number(), z.number(), z.number(),
  z.number(), z.number(), z.number(), z.number(),
  z.number(), z.number(), z.number(), z.number(),
]);
export type Mat4 = z.infer<typeof Mat4Schema>;

export const BoundsMmSchema = z.object({
  minMm: Vec3Schema,
  maxMm: Vec3Schema,
});
export type BoundsMm = z.infer<typeof BoundsMmSchema>;

/**
 * DECISION: canonicalMesh 以内联三角网格存储，而不是 data-URI GLB。
 * 理由：P0 需要同步渲染与确定性体积计算，避免每次展示都重新解码 GLB；
 * P1 落库时再改为「外部文件 + sha256」引用（届时需迁移脚本）。
 * 法线不存储，渲染端用 flatShading 由 GPU 导数计算。
 */
// 用 z.custom 而非 z.instanceof：后者会把类型收窄成 Float32Array<ArrayBuffer>，
// 与从 WASM/文件解析得到的 ArrayBufferLike 不兼容
const Float32ArraySchema = z.custom<Float32Array>((value) => value instanceof Float32Array);
const Uint32ArraySchema = z.custom<Uint32Array>((value) => value instanceof Uint32Array);

export const MeshRefSchema = z.object({
  format: z.literal("tri-mesh-v1"),
  /** mm，xyz 交错，长度 = 顶点数 × 3 */
  positions: Float32ArraySchema,
  /** 三角形索引，长度 = 三角形数 × 3 */
  indices: Uint32ArraySchema,
  triangleCount: z.number().int().nonnegative(),
  boundsMm: BoundsMmSchema,
});
export type MeshRef = z.infer<typeof MeshRefSchema>;

/* ------------------------------------------------------------------ */
/* 内核表示                                                            */
/* ------------------------------------------------------------------ */

export const KernelIdSchema = z.enum(["scad", "b123d", "bpy"]);
export type KernelId = z.infer<typeof KernelIdSchema>;

export const KernelRepSchema = z.object({
  kernelId: KernelIdSchema,
  source: z.string(),
  params: z.record(z.string(), z.unknown()).default({}),
  lastRenderedAt: z.coerce.date().optional(),
});
export type KernelRep = z.infer<typeof KernelRepSchema>;

/* ------------------------------------------------------------------ */
/* 材料与可打印性                                                      */
/* ------------------------------------------------------------------ */

/**
 * DECISION: 导入件不臆造材料，默认 id = "unassigned"。
 * 密度缺失时下游不得计算质量（CLAUDE.md §8.3：质量只来自确定性数据）。
 */
export const MaterialRefSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  colorHex: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  densityGcm3: z.number().positive().optional(),
});
export type MaterialRef = z.infer<typeof MaterialRefSchema>;

/** P0 尚无 inspect_mesh；unchecked 时 manifold / minWallMm 必须为 null，禁止填假值 */
export const PrintabilityReportSchema = z.object({
  status: z.enum(["unchecked", "passed", "failed"]),
  manifold: z.boolean().nullable(),
  minWallMm: z.number().nonnegative().nullable(),
  inspectedAt: z.coerce.date().nullable(),
  issues: z.array(z.string()).default([]),
});
export type PrintabilityReport = z.infer<typeof PrintabilityReportSchema>;

export const ProvenanceSchema = z.object({
  kind: z.enum(["import", "ai-gen", "code-cad", "library"]),
  editable: z.boolean(),
  regenerable: z.boolean(),
  originUrl: z.string().url().optional(),
  lineage: z.array(z.string()),
});
export type Provenance = z.infer<typeof ProvenanceSchema>;

export const PrintRecordSchema = z.object({
  id: z.string().min(1),
  printerId: z.string().optional(),
  startedAt: z.coerce.date(),
  finishedAt: z.coerce.date().optional(),
  result: z.enum(["success", "failed", "aborted", "in_progress"]),
  durationMin: z.number().nonnegative().optional(),
  gcodePath: z.string().optional(),
});
export type PrintRecord = z.infer<typeof PrintRecordSchema>;

/* ------------------------------------------------------------------ */
/* Part / Instance / Assembly                                          */
/* ------------------------------------------------------------------ */

export const PartSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  representations: z.partialRecord(KernelIdSchema, KernelRepSchema).default({}),
  /** DECISION: 导入件没有内核源码，activeKernel 为 null（纯网格零件） */
  activeKernel: KernelIdSchema.nullable(),
  canonicalMesh: MeshRefSchema,
  material: MaterialRefSchema,
  volumeCm3: z.number().nonnegative(),
  printability: PrintabilityReportSchema,
  provenance: ProvenanceSchema,
  printHistory: z.array(PrintRecordSchema).optional(),
  /** true 时 BOM 禁止导出 */
  dirty: z.boolean(),
});
export type Part = z.infer<typeof PartSchema>;

export const InstanceSchema = z.object({
  id: z.string().min(1),
  partId: z.string().min(1),
  transform: Mat4Schema,
  qty: z.number().int().positive(),
  assemblyId: z.string().optional(),
});
export type Instance = z.infer<typeof InstanceSchema>;

export const BomConfigSchema = z.object({
  includePurchased: z.boolean().default(true),
  currency: z.string().default("CNY"),
});
export type BomConfig = z.infer<typeof BomConfigSchema>;

export const AssemblyMetadataSchema = z.object({
  createdAt: z.coerce.date(),
  version: z.number().int().positive(),
  parentVersion: z.string().optional(),
});
export type AssemblyMetadata = z.infer<typeof AssemblyMetadataSchema>;

export const AssemblySchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    units: z.literal("mm"),
    up: z.literal("Z"),
    parts: z.array(PartSchema),
    instances: z.array(InstanceSchema),
    bomConfig: BomConfigSchema,
    metadata: AssemblyMetadataSchema,
  })
  .superRefine((assembly, ctx) => {
    const partIds = new Set<string>();
    assembly.parts.forEach((part, partIndex) => {
      if (partIds.has(part.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["parts", partIndex, "id"],
          message: `重复的 Part id：${part.id}`,
        });
      }
      partIds.add(part.id);
    });

    const instanceIds = new Set<string>();
    assembly.instances.forEach((instance, instanceIndex) => {
      if (instanceIds.has(instance.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["instances", instanceIndex, "id"],
          message: `重复的 Instance id：${instance.id}`,
        });
      }
      instanceIds.add(instance.id);
      if (!partIds.has(instance.partId)) {
        ctx.addIssue({
          code: "custom",
          path: ["instances", instanceIndex, "partId"],
          message: `Instance ${instance.id} 引用了不存在的 Part：${instance.partId}`,
        });
      }
    });
  });
export type Assembly = z.infer<typeof AssemblySchema>;
