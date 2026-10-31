import type { Assembly } from "@/lib/ir/types";
import type { BomRow } from "@/lib/sidecar/types";

/** 装配 → 需打印项：同名零件合并，数量为 Instance.qty 之和（确定性，禁止估算） */
export function assemblyPrintableItems(assembly: Assembly): { name: string; qty: number }[] {
  const byPartId = new Map<string, number>();
  for (const instance of assembly.instances) {
    byPartId.set(instance.partId, (byPartId.get(instance.partId) ?? 0) + instance.qty);
  }
  const byName = new Map<string, number>();
  for (const part of assembly.parts) {
    const qty = byPartId.get(part.id) ?? 1;
    byName.set(part.name, (byName.get(part.name) ?? 0) + qty);
  }
  return [...byName].map(([name, qty]) => ({ name, qty }));
}

/** 需打印行号 → 零件名（爆炸图序号标注用，与 build_bom_rows 的 print 区块同序） */
export function printableRowNumbers(rows: BomRow[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const row of rows) {
    if (row.kind === "print" && !map.has(row.name)) map.set(row.name, row.no);
  }
  return map;
}

export interface FastenerSnippetInput {
  title: string;
  standard?: string;
  threadPitchMm?: number;
  qty?: number;
}

/** 标准件 → bom() 宏源码片段；尺寸注释来自 lookup_fastener 数据，禁止凭记忆写 */
export function bomSnippetForFastener(input: FastenerSnippetInput): string {
  const qty = Math.max(1, Math.round(input.qty ?? 1));
  const facts: string[] = [];
  if (input.standard) facts.push(input.standard);
  if (input.threadPitchMm != null) facts.push(`螺距 ${input.threadPitchMm}mm`);
  const comment = `// ${input.title}${facts.length ? ` · ${facts.join(" · ")}` : " · 尺寸经 lookup_fastener 查询"}`;
  return `${comment}\nbom("${input.title}", qty=${qty});\n`;
}
