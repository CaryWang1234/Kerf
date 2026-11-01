"use client";

import { openAiWith } from "@/lib/ai/handoff";

/**
 * 「交给 AI」入口：把当前这一步的具体问题填进 AI 输入框。
 *
 * 只填不发送——发起对话永远是用户的决定；面板关闭态会被 openAiWith 一并打开。
 */
export default function AskAiButton({
  prompt,
  label = "交给 AI",
  title,
  className = "",
}: {
  prompt: string;
  label?: string;
  title?: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={() => openAiWith(prompt)}
      title={title ?? prompt}
      className={`kerf-mono inline-flex shrink-0 items-center rounded-full border border-kerf-line px-2.5 py-1 text-[10px] text-kerf-muted transition hover:border-kerf-line-strong hover:bg-kerf-hover hover:text-kerf-fg ${className}`}
    >
      {label}
    </button>
  );
}
