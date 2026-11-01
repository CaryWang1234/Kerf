import { describe, expect, it } from "vitest";
import { closeAiPanel, consumeAiPrompt, getAiHandoff, openAiWith, toggleAiPanel } from "@/lib/ai/handoff";

describe("AI handoff store", () => {
  it("opens the panel and keeps the prompt until the panel takes it", () => {
    closeAiPanel();
    openAiWith("这段源码渲染失败了");

    const state = getAiHandoff();
    expect(state.open).toBe(true);
    expect(state.prompt).toBe("这段源码渲染失败了");

    expect(consumeAiPrompt()).toBe("这段源码渲染失败了");
    expect(getAiHandoff().prompt).toBeNull();
    // 取走一次就失效：面板重新挂载不会再把同一句话塞回输入框
    expect(consumeAiPrompt()).toBeNull();
  });

  it("bumps the sequence so clicking the same entry twice re-fills the input", () => {
    openAiWith("检查这个模型能不能打印");
    const first = getAiHandoff().seq;
    consumeAiPrompt();

    openAiWith("检查这个模型能不能打印");
    expect(getAiHandoff().seq).toBeGreaterThan(first);
    expect(getAiHandoff().prompt).toBe("检查这个模型能不能打印");
  });

  it("toggling the panel never drops a pending prompt", () => {
    openAiWith("排 8 件到热床");
    toggleAiPanel();
    expect(getAiHandoff().open).toBe(false);
    expect(getAiHandoff().prompt).toBe("排 8 件到热床");

    toggleAiPanel();
    expect(consumeAiPrompt()).toBe("排 8 件到热床");
  });
});
