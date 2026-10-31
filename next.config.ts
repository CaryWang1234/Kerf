import path from "node:path";
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // 仅打包时静态导出（Tauri 壳可直接加载 out/），避免改变 pnpm start 的本地用法
  output: process.env.NEXT_EXPORT === "1" ? "export" : undefined,
  images: { unoptimized: process.env.NEXT_EXPORT === "1" },
  trailingSlash: process.env.NEXT_EXPORT === "1",
  // 避免 Next 因上级目录的 lockfile 误判 workspace root
  outputFileTracingRoot: path.dirname(fileURLToPath(import.meta.url)),
};

export default nextConfig;
