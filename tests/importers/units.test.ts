import { describe, expect, it } from "vitest";
import { suggestUnitFix } from "../../lib/importers/units";

describe("suggestUnitFix", () => {
  it("正常尺寸不打扰", () => {
    expect(suggestUnitFix(76.2)).toBeNull();
    expect(suggestUnitFix(220)).toBeNull();
  });

  it("过小提示英寸/米两种换算", () => {
    const suggestion = suggestUnitFix(0.5);
    expect(suggestion?.kind).toBe("small");
    expect(suggestion?.options.map((option) => option.factor)).toEqual([25.4, 1000]);
  });

  it("过大提示除以 25.4", () => {
    const suggestion = suggestUnitFix(2540);
    expect(suggestion?.kind).toBe("large");
    expect(suggestion?.options).toHaveLength(1);
    expect(suggestion?.options[0].factor).toBeCloseTo(1 / 25.4, 10);
  });

  it("非法输入不提示", () => {
    expect(suggestUnitFix(Number.NaN)).toBeNull();
    expect(suggestUnitFix(0)).toBeNull();
    expect(suggestUnitFix(-5)).toBeNull();
  });
});