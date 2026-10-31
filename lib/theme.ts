import { useSyncExternalStore } from "react";

export type KerfTheme = "light" | "dark";

const STORAGE_KEY = "kerf.theme";
const listeners = new Set<() => void>();

export function currentTheme(): KerfTheme {
  if (typeof document === "undefined") return "dark";
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

export function applyTheme(theme: KerfTheme): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // 隐私模式下写入失败不影响当前会话
  }
  listeners.forEach((listener) => listener());
}

export function toggleTheme(): void {
  applyTheme(currentTheme() === "dark" ? "light" : "dark");
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useTheme(): KerfTheme {
  return useSyncExternalStore(subscribe, currentTheme, () => "dark");
}
