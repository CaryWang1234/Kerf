import { useSyncExternalStore } from "react";

/**
 * AI 面板的开关状态与「交给 AI」的一次性请求。
 *
 * 面板在关闭时是卸载的，所以入口按钮不能只写输入框——必须先让面板挂载。
 * 状态放在这个 store 里（而不是 DevShell 的 useState），页面才能一行调用 openAiWith()。
 */
export interface AiHandoff {
  open: boolean;
  /** 待填入输入框的请求，面板消费后清空 */
  prompt: string | null;
  /** 每次 openAiWith 递增；重复点同一个入口也要能重新填入，所以不能只依赖 prompt 文本 */
  seq: number;
}

const SERVER_HANDOFF: AiHandoff = { open: false, prompt: null, seq: 0 };

let handoff: AiHandoff = SERVER_HANDOFF;
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getAiHandoff(): AiHandoff {
  return handoff;
}

export function useAiHandoff(): AiHandoff {
  return useSyncExternalStore(subscribe, getAiHandoff, () => SERVER_HANDOFF);
}

export function useAiPanelOpen(): boolean {
  return useAiHandoff().open;
}

export function closeAiPanel(): void {
  if (!handoff.open) return;
  handoff = { ...handoff, open: false };
  emit();
}

export function toggleAiPanel(): void {
  handoff = { ...handoff, open: !handoff.open };
  emit();
}

/** 打开面板并把这句请求填进输入框，等用户回车确认——入口按钮不替用户发起对话。 */
export function openAiWith(prompt: string): void {
  handoff = { open: true, prompt, seq: handoff.seq + 1 };
  emit();
}

export function consumeAiPrompt(): string | null {
  if (!handoff.prompt) return null;
  const prompt = handoff.prompt;
  handoff = { ...handoff, prompt: null };
  emit();
  return prompt;
}
