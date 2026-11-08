export interface UnitFixOption {
  label: string;
  factor: number;
}

export interface UnitFixSuggestion {
  kind: "small" | "large";
  text: string;
  options: UnitFixOption[];
}

function fmt(value: number): string {
  if (value >= 100) return value.toFixed(0);
  if (value >= 1) return value.toFixed(2);
  return value.toPrecision(2);
}

/**
 * STL/OBJ/PLY 没有单位字段，一律按 mm 读（CLAUDE.md §4）。
 * 但英寸/米来源的件读出来会差 25.4 / 1000 倍：这里只给提示与「用户点一下」的
 * 换算，不做自动转换。阈值取打印件常见范围之外（<2mm 或 >1000mm）。
 */
export function suggestUnitFix(longestMm: number): UnitFixSuggestion | null {
  if (!Number.isFinite(longestMm) || longestMm <= 0) return null;
  if (longestMm < 2) {
    return {
      kind: "small",
      text: `最长边只有 ${fmt(longestMm)} mm，源文件可能用了英寸或米。`,
      options: [
        { label: "×25.4（英寸）", factor: 25.4 },
        { label: "×1000（米）", factor: 1000 },
      ],
    };
  }
  if (longestMm > 1000) {
    return {
      kind: "large",
      text: `最长边 ${fmt(longestMm)} mm，源文件可能把英寸当成毫米了。`,
      options: [{ label: "÷25.4（英寸）", factor: 1 / 25.4 }],
    };
  }
  return null;
}