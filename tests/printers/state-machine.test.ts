import { describe, expect, it } from "vitest";
import { canPerform, reducePrinterState } from "../../lib/printers/state-machine";

describe("printer state machine", () => {
  it("只允许状态机定义的动作", () => {
    expect(canPerform("idle", "start")).toBe(true);
    expect(canPerform("idle", "pause")).toBe(false);
    expect(canPerform("printing", "pause")).toBe(true);
    expect(canPerform("printing", "cancel")).toBe(true);
    expect(canPerform("paused", "resume")).toBe(true);
    expect(canPerform("offline", "start")).toBe(false);
  });

  it("动作推进状态", () => {
    expect(reducePrinterState("idle", "start")).toBe("printing");
    expect(reducePrinterState("printing", "pause")).toBe("paused");
    expect(reducePrinterState("paused", "resume")).toBe("printing");
    expect(reducePrinterState("printing", "cancel")).toBe("idle");
    expect(reducePrinterState("printing", "finish")).toBe("idle");
    expect(reducePrinterState("printing", "failure")).toBe("error");
  });

  it("非法事件不改变状态", () => {
    expect(reducePrinterState("idle", "pause")).toBe("idle");
    expect(reducePrinterState("offline", "failure")).toBe("offline");
  });
});
