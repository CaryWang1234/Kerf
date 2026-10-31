"use client";

import { useEffect } from "react";
import { IconMoon, IconSun } from "@/components/shell/icons";
import { toggleTheme, useTheme } from "@/lib/theme";

export default function ThemeToggle({ className = "" }: { className?: string }) {
  const theme = useTheme();
  const dark = theme === "dark";

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "d") {
        event.preventDefault();
        toggleTheme();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <button
      type="button"
      onClick={toggleTheme}
      title={`切换到${dark ? "浅色" : "深色"}模式（Ctrl+D）`}
      aria-label={`切换到${dark ? "浅色" : "深色"}模式`}
      className={`flex h-9 w-9 items-center justify-center rounded-kerf-md border border-transparent text-kerf-muted transition hover:bg-kerf-hover hover:text-kerf-fg ${className}`}
    >
      {dark ? (
        <IconSun className="h-[18px] w-[18px]" />
      ) : (
        <IconMoon className="h-[18px] w-[18px]" />
      )}
    </button>
  );
}
