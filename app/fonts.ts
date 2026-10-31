import localFont from "next/font/local";

export const kerfMono = localFont({
  src: "../node_modules/geist/dist/fonts/geist-mono/GeistMono-Variable.woff2",
  variable: "--font-kerf-mono",
  weight: "100 900",
  display: "swap",
  fallback: [
    "ui-monospace",
    "SFMono-Regular",
    "SF Mono",
    "Menlo",
    "Consolas",
    "HarmonyOS Sans SC",
    "Noto Sans SC",
    "monospace",
  ],
});
