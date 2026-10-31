import { afterEach, describe, expect, it, vi } from "vitest";
import { AiError, streamAiChat } from "@/lib/ai/client";
import type { AiEvent } from "@/lib/ai/types";

function sseResponse(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(body, {
    status,
    headers: { "content-type": "text/event-stream" },
  });
}

function frame(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

async function collect(response: Response): Promise<AiEvent[]> {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
  const events: AiEvent[] = [];
  for await (const event of streamAiChat("session-1", { message: "检查壁厚" })) {
    events.push(event);
  }
  return events;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("streamAiChat", () => {
  it("跨 chunk 解析 SSE，并保留工具调用事件", async () => {
    const events = await collect(
      sseResponse([
        frame({ type: "run.started", runId: "r1" }),
        'data: {"type":"message.delta","delta":"你"}\n\ndata: {"type":"message.delta","del',
        'ta":"好"}\n\n',
        frame({
          type: "tool.finished",
          call: { id: "c1", name: "get_workspace", status: "ok" },
        }),
        "data: [DONE]\n\n",
      ]),
    );

    expect(events[0]).toMatchObject({ type: "run.started", runId: "r1" });
    expect(events.filter((event) => event.type === "message.delta")).toEqual([
      { type: "message.delta", delta: "你" },
      { type: "message.delta", delta: "好" },
    ]);
    expect(events.at(-1)).toMatchObject({
      type: "tool.finished",
      call: { id: "c1", status: "ok" },
    });
  });

  it("忽略心跳与非 JSON data 行", async () => {
    const events = await collect(
      sseResponse([": keep-alive\n\n", "data: not-json\n\n", frame({ type: "run.finished", reason: "completed" })]),
    );
    expect(events).toEqual([{ type: "run.finished", reason: "completed" }]);
  });

  it("HTTP 失败抛出 AiError", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("模型不可用", { status: 503 })),
    );
    await expect(
      (async () => {
        for await (const _event of streamAiChat("session-1", { message: "hi" })) {
          // 不应产生事件
        }
      })(),
    ).rejects.toBeInstanceOf(AiError);
  });
});
