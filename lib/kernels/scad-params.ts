import type { ParamDef } from "./types";

const ASSIGNMENT = /^(\s*)([A-Za-z_]\w*)\s*=\s*(-?\d+(?:\.\d+)?)\s*;/;
const RANGE = /\/\/\s*\[\s*(-?\d+(?:\.\d+)?)\s*:\s*(-?\d+(?:\.\d+)?)(?:\s*:\s*(-?\d+(?:\.\d+)?))?\s*\]/;

export function defaultStep(low: number, high: number): number {
  const span = Math.abs(high - low);
  for (const step of [0.01, 0.05, 0.1, 0.5, 1, 2, 5, 10]) {
    if (span / step <= 200) return step;
  }
  return 10;
}

/** 与 server/tools/extract_params.py 保持同一规则 */
export function extractScadParams(source: string): ParamDef[] {
  const params: ParamDef[] = [];
  source.split("\n").forEach((line, index) => {
    const assignment = ASSIGNMENT.exec(line);
    if (!assignment) return;
    const range = RANGE.exec(line);
    if (!range) return;
    const low = Number(range[1]);
    const high = Number(range[2]);
    if (!Number.isFinite(low) || !Number.isFinite(high) || high <= low) return;
    params.push({
      name: assignment[2],
      value: Number(assignment[3]),
      min: low,
      max: high,
      step: range[3] ? Number(range[3]) : defaultStep(low, high),
      line: index + 1,
    });
  });
  return params;
}

/** 只改数值，保留缩进、分号与行尾注释 */
export function rewriteScadParam(source: string, name: string, value: number): string {
  const lines = source.split("\n");
  const pattern = new RegExp(`^(\\s*${escapeRegExp(name)}\\s*=\\s*)(-?\\d+(?:\\.\\d+)?)(\\s*;.*)$`);
  for (let index = 0; index < lines.length; index++) {
    const match = pattern.exec(lines[index]);
    if (match) {
      lines[index] = `${match[1]}${formatNumber(value)}${match[3]}`;
      return lines.join("\n");
    }
  }
  throw new Error(`参数不存在：${name}`);
}

export function paramValues(params: ParamDef[]): Record<string, number> {
  return Object.fromEntries(params.map((param) => [param.name, param.value]));
}

function formatNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(4)));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
