"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import AiPanel from "@/components/ai/AiPanel";
import { KerfMark } from "@/components/brand/KerfMark";
import { IconChat, IconCube, IconImport, IconPrint } from "@/components/shell/icons";
import PartTools from "@/components/parts/PartTools";
import ThemeToggle from "@/components/theme/ThemeToggle";
import { closeAiPanel, toggleAiPanel, useAiPanelOpen } from "@/lib/ai/handoff";
import { getHealth } from "@/lib/sidecar/client";
import { ORIGIN_LABELS, assemblyFingerprint, useWorkbench } from "@/lib/workbench";

export interface DevStatusItem {
  label: string;
  value: string;
  tone?: "default" | "strong" | "error";
}

export interface DevShellProps {
  title: string;
  eyebrow?: string;
  actions?: ReactNode;
  status?: DevStatusItem[];
  children: ReactNode;
}

const NAV = [
  { href: "/dev/preview", label: "导入", icon: IconImport },
  { href: "/dev/model", label: "建模", icon: IconCube },
  { href: "/dev/print", label: "打印", icon: IconPrint },
];

const BUTTON_BASE =
  "kerf-mono inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-full px-3.5 text-[10px] uppercase tracking-[0.08em] transition duration-[140ms] ease-[cubic-bezier(.2,.8,.2,1)] hover:-translate-y-px active:translate-y-px active:scale-[.985] active:duration-[90ms] disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:translate-y-0";

const BUTTON_STYLES = {
  primary: "bg-kerf-accent text-kerf-accent-fg hover:bg-kerf-accent-hover",
  ghost:
    "border border-kerf-line bg-kerf-card text-kerf-muted hover:border-kerf-line-strong hover:bg-kerf-hover hover:text-kerf-fg",
} as const;

export default function DevShell({ title, eyebrow, actions, status, children }: DevShellProps) {
  const pathname = usePathname();
  const workbench = useWorkbench();
  const aiOpen = useAiPanelOpen();
  const [sidecarVersion, setSidecarVersion] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getHealth()
      .then((health) => {
        if (!cancelled) setSidecarVersion(health.version ?? null);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "i") {
        event.preventDefault();
        toggleAiPanel();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const originLabel = workbench.origin ? ORIGIN_LABELS[workbench.origin] : null;
  // 这一盘切没切过、切的是不是当前几何：切页之后也该看得见
  const jobSlice = workbench.job?.slice ?? null;
  const jobFresh = Boolean(
    workbench.job &&
      workbench.assembly &&
      workbench.job.fingerprint === assemblyFingerprint(workbench.assembly),
  );
  const jobLabel = !jobSlice
    ? null
    : jobSlice.ok
      ? `${jobFresh ? "已切片" : "结果过期"} · ${jobSlice.printTime || "GCODE"}`
      : "切片失败";
  const jobTone = !jobSlice || !jobFresh ? "faint" : jobSlice.ok ? "accent" : "danger";
  const isActive = (href: string) => pathname === href || pathname.startsWith(`${href}/`);

  return (
    <div className="flex h-screen flex-col bg-kerf-bg text-kerf-fg md:flex-row">
      <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-kerf-line px-2 md:hidden">
        <Link href="/dev/preview" className="flex items-center gap-2 pl-1.5">
          <span className="kerf-mono text-[12px] font-semibold tracking-[0.24em] text-kerf-fg">KERF</span>
          <span className="h-1 w-1 rounded-full bg-kerf-accent" />
        </Link>
        <nav className="flex items-center gap-0.5">
          {NAV.map((item) => {
            const active = isActive(item.href);
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-label={item.label}
                aria-current={active ? "page" : undefined}
                className={`flex h-9 w-9 items-center justify-center rounded-kerf-md transition duration-[140ms] hover:bg-kerf-hover active:scale-[.96] active:duration-[90ms] ${
                  active
                    ? "bg-kerf-active text-kerf-fg"
                    : "text-kerf-muted hover:text-kerf-fg"
                }`}
              >
                <Icon className="h-[18px] w-[18px]" />
              </Link>
            );
          })}
        </nav>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={toggleAiPanel}
            title="AI 助手（Ctrl+I）"
            aria-pressed={aiOpen}
            className={`flex h-9 w-9 items-center justify-center rounded-kerf-md transition duration-[140ms] active:scale-[.96] active:duration-[90ms] ${
              aiOpen ? "bg-kerf-accent-soft text-kerf-accent" : "text-kerf-muted hover:bg-kerf-hover hover:text-kerf-fg"
            }`}
          >
            <IconChat className="h-[18px] w-[18px]" />
          </button>
          <ThemeToggle />
        </div>
      </header>

      <aside className="hidden w-[76px] shrink-0 flex-col items-center border-r border-kerf-line bg-kerf-bg py-3 md:flex">
        <Link
          href="/dev/preview"
          title="KERF"
          className="mb-5 flex h-10 w-10 items-center justify-center rounded-kerf-md bg-kerf-fg text-kerf-bg transition duration-[140ms] hover:opacity-90 active:scale-[.96] active:duration-[90ms]"
        >
          <KerfMark className="h-[30px] w-[30px]" tone="accent" />
        </Link>
        <nav className="flex w-full flex-col items-center gap-1">
          {NAV.map((item) => {
            const active = isActive(item.href);
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={`relative flex w-[58px] flex-col items-center gap-1 rounded-kerf-md py-2 transition duration-[140ms] active:scale-[.96] active:duration-[90ms] ${
                  active
                    ? "bg-kerf-active text-kerf-fg"
                    : "text-kerf-muted hover:bg-kerf-hover hover:text-kerf-fg"
                }`}
              >
                <Icon className="h-[19px] w-[19px]" />
                <span className="text-[9.5px] leading-none">{item.label}</span>
              </Link>
            );
          })}
        </nav>
        <div className="mt-auto flex flex-col items-center gap-1">
          <button
            type="button"
            onClick={toggleAiPanel}
            title="AI 助手（Ctrl+I）"
            aria-pressed={aiOpen}
            className={`flex w-[58px] flex-col items-center gap-1 rounded-kerf-md py-2 transition ${
              aiOpen
                ? "bg-kerf-accent-soft text-kerf-accent"
                : "text-kerf-muted hover:bg-kerf-hover hover:text-kerf-fg"
            }`}
          >
            <IconChat className="h-[19px] w-[19px]" />
            <span className="text-[9.5px] leading-none">AI</span>
          </button>
          <ThemeToggle />
        </div>
      </aside>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-3 px-4 lg:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <h1 className="truncate text-[15px] font-semibold tracking-tight text-kerf-fg">{title}</h1>
            {eyebrow ? (
              <span className="kerf-mono hidden shrink-0 rounded-full border border-kerf-line px-2 py-0.5 text-[9px] tracking-[0.14em] text-kerf-faint sm:inline-block">
                {eyebrow}
              </span>
            ) : null}
            <span className="hidden max-w-[240px] items-center gap-1.5 rounded-full border border-kerf-line bg-kerf-card px-2.5 py-1 text-[10px] xl:flex">
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  workbench.assembly ? "bg-kerf-accent" : "bg-kerf-faint"
                }`}
              />
              <span className="kerf-mono truncate text-kerf-muted">
                {workbench.assembly
                  ? `${originLabel ?? "当前"} · ${workbench.assembly.name}`
                  : "未锚定模型"}
              </span>
            </span>
            {jobLabel ? (
              <span
                title="这一盘的切片结果（工作台共享，切页不丢）"
                className="hidden max-w-[220px] items-center gap-1.5 rounded-full border border-kerf-line bg-kerf-card px-2.5 py-1 text-[10px] xl:flex"
              >
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    jobTone === "accent"
                      ? "bg-kerf-accent"
                      : jobTone === "danger"
                        ? "bg-kerf-danger"
                        : "bg-kerf-faint"
                  }`}
                />
                <span className="kerf-mono truncate text-kerf-muted">{jobLabel}</span>
              </span>
            ) : null}
          </div>
          <div className="kerf-no-scrollbar ml-auto flex min-w-0 flex-1 items-center justify-end gap-1.5 overflow-x-auto">
            <PartTools />
            {actions}
          </div>
        </header>

        <main className="min-h-0 flex-1">{children}</main>

        <footer className="kerf-mono kerf-no-scrollbar flex h-7 shrink-0 items-center gap-4 overflow-x-auto border-t border-kerf-line/70 px-4 text-[10px] tracking-wide text-kerf-muted lg:px-6">
          {status?.map((item) => (
            <span key={item.label} className="flex shrink-0 items-center gap-1.5">
              <span className="text-kerf-faint">{item.label}</span>
              <span
                className={
                  item.tone === "error"
                    ? "text-kerf-danger"
                    : item.tone === "strong"
                      ? "text-kerf-fg"
                      : "text-kerf-muted"
                }
              >
                {item.value}
              </span>
            </span>
          ))}
          <span className="ml-auto hidden shrink-0 items-center gap-1.5 text-kerf-faint lg:flex">
            {sidecarVersion ? (
              <span title="sidecar 版本（server/app_version.py）">v{sidecarVersion}</span>
            ) : (
              <span className="text-kerf-danger">SIDECAR OFFLINE</span>
            )}
            <span>·</span>
            <span>Ctrl+I AI</span>
            <span>·</span>
            <span>Ctrl+D 明暗</span>
          </span>
        </footer>
      </div>

      {aiOpen ? <AiPanel onClose={closeAiPanel} /> : null}
    </div>
  );
}

export function ToolButton({
  variant = "ghost",
  className = "",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "ghost" }) {
  return (
    <button
      type="button"
      className={`${BUTTON_BASE} ${BUTTON_STYLES[variant]} ${className}`}
      {...props}
    />
  );
}

export function ToolLink({
  href,
  variant = "ghost",
  className = "",
  children,
}: {
  href: string;
  variant?: "primary" | "ghost";
  className?: string;
  children: ReactNode;
}) {
  return (
    <Link href={href} className={`${BUTTON_BASE} ${BUTTON_STYLES[variant]} ${className}`}>
      {children}
    </Link>
  );
}
