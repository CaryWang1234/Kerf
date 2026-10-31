import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  defaultStep,
  extractScadParams,
  paramValues,
  rewriteScadParam,
} from "../../lib/kernels/scad-params";

const SAMPLE = `wallMm = 3;      // [0.8:6]
angleDeg = 45;   // [20:70:5]
hidden = 12;
badRange = 5;    // [10:2]`;

describe("extractScadParams", () => {
  it("只提取带范围注解的参数", () => {
    const params = extractScadParams(SAMPLE);
    expect(params.map((param) => param.name)).toEqual(["wallMm", "angleDeg"]);
    expect(params[0]).toMatchObject({ value: 3, min: 0.8, max: 6, line: 1 });
    expect(params[1].step).toBe(5);
  });

  it("解析仓库里的示例模型", () => {
    const source = readFileSync(resolve("server/examples/phone-holder.scad"), "utf8");
    const params = extractScadParams(source);
    expect(params).toHaveLength(8);
    expect(paramValues(params)).toMatchObject({ pipeDiaMm: 22, angleDeg: 45 });
  });

  it("默认步长按跨度选择", () => {
    expect(defaultStep(0, 10)).toBe(0.05);
    expect(defaultStep(0, 1000)).toBe(5);
  });
});

describe("rewriteScadParam", () => {
  it("保留缩进和行尾注释", () => {
    expect(rewriteScadParam("    wallMm = 3; // [0.8:6]", "wallMm", 2.5)).toBe(
      "    wallMm = 2.5; // [0.8:6]",
    );
  });

  it("参数不存在时报错", () => {
    expect(() => rewriteScadParam("a = 1;", "b", 2)).toThrow(/b/);
  });
});
