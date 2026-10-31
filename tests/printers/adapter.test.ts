import { afterEach, describe, expect, it, vi } from "vitest";
import { PrinterError, createBambuAdapter } from "../../lib/printers/adapter";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("SidecarPrinterAdapter", () => {
  it("读取并归一化 Bambu 状态", async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(
        jsonResponse({
          ok: true,
          configured: true,
          status: {
            state: "printing",
            progressPct: 42,
            nozzleTempC: 220,
            bedTempC: 60,
            jobName: "bracket",
            remainingMin: 18,
          },
        }),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const adapter = createBambuAdapter();
    const status = await adapter.getStatus();
    expect(status.state).toBe("printing");
    expect(status.progressPct).toBe(42);
    expect(status.jobName).toBe("bracket");
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining("/api/printers/bambu/status"));
  });

  it("未配置时抛出带 configured=false 的错误", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          jsonResponse({
            ok: false,
            configured: false,
            error: "BAMBU_SDK_BRIDGE 未配置",
            hint: "设置官方 SDK 桥接",
          }),
        ),
      ),
    );
    const adapter = createBambuAdapter();
    await expect(adapter.getStatus()).rejects.toMatchObject({
      name: "PrinterError",
      configured: false,
      hint: "设置官方 SDK 桥接",
    });
    await expect(adapter.getStatus()).rejects.toBeInstanceOf(PrinterError);
  });

  it("动作映射到正确的 sidecar 端点", async () => {
    const fetchMock = vi.fn(() => Promise.resolve(jsonResponse({ ok: true })));
    vi.stubGlobal("fetch", fetchMock);
    const adapter = createBambuAdapter();

    await adapter.pause();
    expect(fetchMock).toHaveBeenLastCalledWith(
      expect.stringContaining("/api/printers/bambu/action/pause"),
      expect.objectContaining({ method: "POST" }),
    );

    await adapter.cancel();
    expect(fetchMock).toHaveBeenLastCalledWith(
      expect.stringContaining("/api/printers/bambu/action/stop"),
      expect.objectContaining({ method: "POST" }),
    );
  });
});
