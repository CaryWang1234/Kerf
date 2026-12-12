"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import AiPanel from "@/components/ai/AiPanel";
import { KerfMark } from "@/components/brand/KerfMark";
import { IconChat, IconCube, IconImport, IconPrint } from "@/components/shell/icons";
import PartTools from "@/components/parts/PartTools";
import ThemeToggle from "@/components/theme/ThemeToggle";
import { closeAiPanel, toggleAiPanel, useAiPanelOpen } from "@/lib/ai/handoff";
import type { ProjectEntry } from "@/lib/project/codec";
import { getHealth, getProjects } from "@/lib/sidecar/client";
import {
  ORIGIN_LABELS,
  activateWorkbenchProject,
  assemblyFingerprint,
  createEmptyWorkbenchProject,
  duplicateWorkbenchProject,
  flushWorkbenchSave,
  hydrateWorkbench,
  pauseWorkbenchSave,
  renameWorkbenchProject,
  useWorkbench,
  type WorkbenchSaveState,
} from "@/lib/workbench";

export interface DevStatusItem {
  label: string;
  value: string;
  tone?: "default" | "strong" | "error";
}

export interface DevShellProps {
  title: string;
  actions?: ReactNode;
  status?: DevStatusItem[];
  children: ReactNode;
}

const STEPS = [
  { href: "/dev/preview", label: "导入", icon: IconImport, hint: "把 STL / OBJ / PLY / GLB 带进项目" },
  { href: "/dev/model", label: "建模", icon: IconCube, hint: "改参数或写 OpenSCAD，检查尺寸与壁厚" },
  { href: "/dev/print", label: "打印", icon: IconPrint, hint: "摆上热床、切片，得到 G-code 与采购清单" },
] as const;

const BUTTON_BASE =
  "kerf-mono inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-full px-3.5 text-[10px] uppercase tracking-[0.08em] transition duration-[140ms] ease-[cubic-bezier(.2,.8,.2,1)] hover:-translate-y-px active:translate-y-px active:scale-[.985] active:duration-[90ms] disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:translate-y-0";

const BUTTON_STYLES = {
  primary: "bg-kerf-accent text-kerf-accent-fg hover:bg-kerf-accent-hover",
  ghost:
    "border border-kerf-line bg-kerf-card text-kerf-muted hover:border-kerf-line-strong hover:bg-kerf-hover hover:text-kerf-fg",
} as const;

function saveText(state: WorkbenchSaveState, updatedAt: string | null): string {
  if (state === "saving") return "保存中…";
  if (state === "error") return "保存失败";
  if (state === "saved" && updatedAt) {
    const time = new Date(updatedAt);
    if (!Number.isNaN(time.getTime())) {
      return `已保存 ${time.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}`;
    }
  }
  return "自动保存";
}

function originLabel(origin: "import" | "model" | "demo" | null): string {
  return origin ? ORIGIN_LABELS[origin] : "零件";
}

export default function DevShell({ title, actions, status, children }: DevShellProps) {
  const pathname = usePathname();
  const workbench = useWorkbench();
  const aiOpen = useAiPanelOpen();
  const [sidecarVersion, setSidecarVersion] = useState<string | null>(null);
  const [sidecarState, setSidecarState] = useState<"loading" | "ready" | "offline">("loading");
  const [helpOpen, setHelpOpen] = useState(false);
  const helpRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void hydrateWorkbench();
    const onHide = () => flushWorkbenchSave();
    window.addEventListener("pagehide", onHide);
    return () => window.removeEventListener("pagehide", onHide);
  }, []);

  useEffect(() => {
    let cancelled = false;
    getHealth()
      .then((health) => {
        if (!cancelled) {
          setSidecarVersion(health.version ?? null);
          setSidecarState("ready");
        }
      })
      .catch(() => {
        if (!cancelled) setSidecarState("offline");
      });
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

  // 使用说明：点外面或 Esc 收起
  useEffect(() => {
    if (!helpOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!helpRef.current?.contains(event.target as Node)) setHelpOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setHelpOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [helpOpen]);

  const { assembly, origin, scad, job, project } = workbench;
  const fingerprint = assembly ? assemblyFingerprint(assembly) : null;
  const jobFresh = Boolean(job && fingerprint && job.fingerprint === fingerprint);
  const slice = job?.slice ?? null;
  const plate = job?.plate ?? null;
  const isActive = (href: string) => pathname === href || pathname.startsWith(`${href}/`);

  const steps = [
    {
      ...STEPS[0],
      detail: assembly ? assembly.name : "选文件或用示例",
      done: Boolean(assembly),
      blocked: false,
    },
    {
      ...STEPS[1],
      detail: scad ? scad.modelName : assembly ? "导入件 · 只读几何" : "先完成第 1 步",
      done: Boolean(scad),
      blocked: !assembly,
    },
    {
      ...STEPS[2],
      detail: !assembly
        ? "先完成第 1 步"
        : slice
          ? jobFresh
            ? slice.ok
              ? `已切片 · ${slice.printTime || "GCODE"}`
              : "切片失败"
            : "结果过期"
          : plate
            ? "待切片"
            : "待排盘",
      done: Boolean(jobFresh && slice?.ok),
      blocked: !assembly,
    },
  ];

  const nextStep = !assembly
    ? pathname === "/dev/preview"
      ? null
      : { href: "/dev/preview", label: "第 1 步：导入零件" }
    : pathname === "/dev/preview"
      ? { href: "/dev/model", label: "下一步：建模 / 检查" }
      : pathname === "/dev/model"
        ? { href: "/dev/print", label: "下一步：打印" }
        : null;

  return (
    <div className="flex h-screen flex-col bg-kerf-bg text-kerf-fg md:flex-row">
      <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-kerf-line px-2 md:hidden">
        <Link href="/dev/preview" className="flex items-center gap-2 pl-1.5">
          <span className="kerf-mono text-[12px] font-semibold tracking-[0.24em] text-kerf-fg">KERF</span>
          <span className="h-1 w-1 rounded-full bg-kerf-accent" />
        </Link>
        <nav className="flex items-center gap-0.5">
          {steps.map((step) => {
            const active = isActive(step.href);
            const Icon = step.icon;
            return (
              <Link
                key={step.href}
                href={step.href}
                aria-label={step.label}
                aria-current={active ? "page" : undefined}
                className={`relative flex h-9 w-9 items-center justify-center rounded-kerf-md transition duration-[140ms] hover:bg-kerf-hover active:scale-[.96] active:duration-[90ms] ${
                  active
                    ? "bg-kerf-active text-kerf-fg"
                    : "text-kerf-muted hover:text-kerf-fg"
                }`}
              >
                <Icon className="h-[18px] w-[18px]" />
                {step.done ? (
                  <span className="absolute right-1.5 top-1.5 h-1 w-1 rounded-full bg-kerf-accent" />
                ) : null}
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

      <aside className="hidden w-[228px] shrink-0 flex-col border-r border-kerf-line bg-kerf-bg py-3 md:flex">
        <Link href="/dev/preview" title="KERF" className="mx-4 flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center transition duration-[140ms] hover:opacity-90 active:scale-[.96] active:duration-[90ms]">
            <KerfMark className="h-[28px] w-[28px]" />
          </span>
          <span className="kerf-mono text-[12px] font-semibold tracking-[0.22em] text-kerf-fg">KERF</span>
        </Link>

        <p className="kerf-mono mt-6 px-4 text-[9px] tracking-[0.18em] text-kerf-faint">流程</p>
        <ol className="mt-1.5 flex flex-col gap-0.5 px-2">
          {steps.map((step, index) => {
            const active = isActive(step.href);
            const Icon = step.icon;
            return (
              <li key={step.href}>
                <Link
                  href={step.href}
                  title={step.hint}
                  aria-current={active ? "page" : undefined}
                  className={`flex items-start gap-2.5 rounded-kerf-md px-2.5 py-2 transition duration-[140ms] active:scale-[.99] active:duration-[90ms] ${
                    active ? "bg-kerf-active" : "hover:bg-kerf-hover"
                  }`}
                >
                  <span
                    className={`kerf-mono mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-[10px] ${
                      step.done
                        ? "border-kerf-accent bg-kerf-accent text-kerf-accent-fg"
                        : active
                          ? "border-kerf-accent text-kerf-accent"
                          : "border-kerf-line text-kerf-faint"
                    }`}
                  >
                    {index + 1}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <Icon className={`h-3.5 w-3.5 ${active ? "text-kerf-fg" : "text-kerf-muted"}`} />
                      <span className={`text-[12px] ${active ? "text-kerf-fg" : "text-kerf-muted"}`}>
                        {step.label}
                      </span>
                      {step.blocked ? (
                        <span className="kerf-mono ml-auto text-[9px] text-kerf-faint">缺零件</span>
                      ) : null}
                    </span>
                    <span className="kerf-mono mt-0.5 block truncate text-[9px] text-kerf-faint">
                      {step.detail}
                    </span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ol>

        {nextStep ? (
          <div className="mt-3 px-3">
            <ToolLink href={nextStep.href} variant="primary" className="w-full">
              {nextStep.label}
            </ToolLink>
          </div>
        ) : null}

        <div className="mt-auto flex items-center gap-1 px-2 pt-3">
          <button
            type="button"
            onClick={toggleAiPanel}
            title="AI 助手（Ctrl+I）"
            aria-pressed={aiOpen}
            className={`flex h-9 flex-1 items-center gap-2 rounded-kerf-md px-2.5 transition duration-[140ms] active:scale-[.98] active:duration-[90ms] ${
              aiOpen
                ? "bg-kerf-accent-soft text-kerf-accent"
                : "text-kerf-muted hover:bg-kerf-hover hover:text-kerf-fg"
            }`}
          >
            <IconChat className="h-[17px] w-[17px]" />
            <span className="text-[11px]">AI 助手</span>
            <span className="kerf-mono ml-auto text-[9px] text-kerf-faint">^I</span>
          </button>
          <ThemeToggle />
        </div>
      </aside>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-3 px-4 lg:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <h1 className="truncate text-[15px] font-semibold tracking-tight text-kerf-fg">{title}</h1>
            <ProjectMenu
              name={project?.name ?? null}
              saveState={workbench.saveState}
              updatedAt={project?.updatedAt ?? null}
              currentId={project?.id ?? null}
              hydrated={workbench.hydrated}
            />
            {assembly ? (
              <span className="kerf-mono hidden shrink-0 rounded-full border border-kerf-line px-2 py-0.5 text-[9px] tracking-[0.12em] text-kerf-faint lg:inline-block">
                {originLabel(origin)}
              </span>
            ) : null}
          </div>
          <div className="kerf-no-scrollbar ml-auto flex min-w-0 flex-1 items-center justify-end gap-1.5 overflow-x-auto">
            <PartTools />
            {actions}
          </div>
          <div ref={helpRef} className="relative shrink-0">
            <button
              type="button"
              onClick={() => setHelpOpen((value) => !value)}
              aria-label="使用说明"
              aria-expanded={helpOpen}
              title="使用说明"
              className={`flex h-8 w-8 items-center justify-center rounded-full border text-[12px] transition duration-[140ms] active:scale-[.96] active:duration-[90ms] ${
                helpOpen
                  ? "border-kerf-line-strong bg-kerf-hover text-kerf-fg"
                  : "border-kerf-line text-kerf-muted hover:bg-kerf-hover hover:text-kerf-fg"
              }`}
            >
              ?
            </button>
            {helpOpen ? (
              <HelpPanel hasPart={Boolean(assembly)} onClose={() => setHelpOpen(false)} />
            ) : null}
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
            {sidecarState === "offline" ? (
              <span className="text-kerf-danger">SIDECAR OFFLINE</span>
            ) : sidecarVersion ? (
              <span title="sidecar 版本（server/app_version.py）">v{sidecarVersion}</span>
            ) : (
              <span title="正在连接 sidecar">SIDECAR …</span>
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

function HelpPanel({ hasPart, onClose }: { hasPart: boolean; onClose: () => void }) {
  const rows = [
    ["01", "导入", "拖入 STL / OBJ / PLY / GLB，或用示例。"],
    ["02", "建模 / 检查", "改参数或写 OpenSCAD，看尺寸、壁厚和悬空面。"],
    ["03", "打印", "摆上热床、切片，得到 G-code；采购清单一并导出。"],
  ];
  return (
    <div className="absolute right-0 top-full z-50 mt-2 w-[320px] rounded-kerf-lg border border-kerf-line bg-kerf-card p-4 shadow-2xl shadow-black/30">
      <p className="text-[12px] font-medium text-kerf-fg">从零件到可打印的文件</p>
      <ol className="mt-3 space-y-3">
        {rows.map(([index, label, text]) => (
          <li key={index} className="flex gap-2.5">
            <span className="kerf-mono mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-kerf-line text-[9px] text-kerf-faint">
              {index}
            </span>
            <span className="min-w-0 text-[11px] leading-5">
              <span className="text-kerf-fg">{label}</span>
              <span className="text-kerf-muted"> — {text}</span>
            </span>
          </li>
        ))}
      </ol>
      <p className="mt-3 text-[10px] leading-4 text-kerf-faint">项目自动保存在本机；复制项目可保留当前状态再放心试验。</p>
      <div className="mt-3 border-t border-kerf-line/70 pt-3">
        <Link
          href={hasPart ? "/dev/preview" : "/dev/model?example=1"}
          onClick={onClose}
          className="kerf-mono text-[10px] text-kerf-fg underline decoration-kerf-faint underline-offset-2 transition hover:decoration-kerf-fg"
        >
          {hasPart ? "导入另一个零件 →" : "用示例走一遍 →"}
        </Link>
      </div>
    </div>
  );
}

function ProjectMenu({
  name,
  saveState,
  updatedAt,
  currentId,
  hydrated,
}: {
  name: string | null;
  saveState: WorkbenchSaveState;
  updatedAt: string | null;
  currentId: string | null;
  hydrated: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(name ?? "");
  const [recent, setRecent] = useState<ProjectEntry[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDraft(name ?? "");
  }, [currentId, name]);

  const openMenu = () => {
    setOpen(true);
    void getProjects()
      .then(setRecent)
      .catch(() => setRecent([]));
  };

  const commitName = () => {
    if (draft.trim() && draft.trim() !== name) renameWorkbenchProject(draft);
    else setDraft(name ?? "");
  };

  const openProject = async (id: string) => {
    setBusy(true);
    try {
      await pauseWorkbenchSave();
      await activateWorkbenchProject(id);
      window.location.assign("/dev/preview");
    } finally {
      setBusy(false);
    }
  };

  const newProject = async () => {
    await pauseWorkbenchSave();
    await createEmptyWorkbenchProject();
    window.location.assign("/dev/preview");
  };

  const duplicateProject = async () => {
    setBusy(true);
    setError(null);
    try {
      await duplicateWorkbenchProject();
      window.location.assign("/dev/preview");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "复制项目失败");
      setBusy(false);
    }
  };

  return (
    <div className="relative shrink-0">
      <button
        type="button"
        onClick={() => (open ? setOpen(false) : openMenu())}
        className="flex max-w-[260px] items-center gap-1.5 rounded-full border border-kerf-line bg-kerf-card px-2.5 py-1 text-[10px] text-kerf-muted transition duration-[140ms] hover:border-kerf-line-strong hover:text-kerf-fg active:scale-[.98] active:duration-[90ms]"
        title="项目：重命名 / 复制 / 新建 / 最近"
      >
        <span
          className={`h-1.5 w-1.5 shrink-0 rounded-full ${
            saveState === "error"
              ? "bg-kerf-danger"
              : saveState === "saving"
                ? "bg-kerf-warn"
                : "bg-kerf-accent"
          }`}
        />
        <span className="truncate">{hydrated ? (name ?? "未打开项目") : "载入项目…"}</span>
        <span className="kerf-mono text-[9px] text-kerf-faint">
          {hydrated ? saveText(saveState, updatedAt) : ""}
        </span>
        <span className="text-kerf-faint">▾</span>
      </button>

      {open ? (
        <>
          <button
            type="button"
            aria-label="关闭项目菜单"
            className="fixed inset-0 z-40 cursor-default"
            onClick={() => setOpen(false)}
          />
          <div className="absolute left-0 top-full z-50 mt-2 w-[300px] rounded-kerf-lg border border-kerf-line bg-kerf-card p-2.5 shadow-2xl shadow-black/30">
            <p className="kerf-mono px-1 text-[9px] tracking-[0.16em] text-kerf-faint">当前项目</p>
            <input
              value={draft}
              disabled={!name}
              onChange={(event) => setDraft(event.target.value)}
              onBlur={commitName}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
                if (event.key === "Escape") {
                  setDraft(name ?? "");
                  setOpen(false);
                }
              }}
              className="mt-1.5 w-full rounded-kerf-sm border border-kerf-line bg-kerf-bg px-2 py-1.5 text-[12px] text-kerf-fg outline-none transition focus:border-kerf-line-strong"
              aria-label="项目名称"
            />
            <p className="kerf-mono mt-1 px-1 text-[9px] text-kerf-faint">{saveText(saveState, updatedAt)}</p>

            <div className="mt-2.5 flex items-center justify-between border-t border-kerf-line/70 pt-2">
              <span className="kerf-mono px-1 text-[9px] tracking-[0.16em] text-kerf-faint">最近项目</span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={busy || !name}
                  onClick={() => void duplicateProject()}
                  title="保留当前项目，另存一份副本并打开"
                  className="kerf-mono rounded-full border border-kerf-line px-2.5 py-1 text-[9px] text-kerf-muted transition hover:border-kerf-line-strong hover:text-kerf-fg active:scale-[.97] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {busy ? "处理中…" : "复制项目"}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void newProject()}
                  className="kerf-mono rounded-full border border-kerf-line px-2.5 py-1 text-[9px] text-kerf-muted transition hover:border-kerf-line-strong hover:text-kerf-fg active:scale-[.97] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  新建项目
                </button>
              </div>
            </div>
            {error ? (
              <p role="alert" className="mt-2 rounded-kerf-sm bg-kerf-hover px-2 py-1.5 text-[10px] text-kerf-danger">
                {error}
              </p>
            ) : null}
            <ul className="mt-1 max-h-[220px] overflow-y-auto">
              {recent === null ? (
                <li className="px-1 py-2 text-[11px] text-kerf-faint">读取中…</li>
              ) : recent.filter((entry) => entry.id !== currentId).length === 0 ? (
                <li className="px-1 py-2 text-[11px] text-kerf-faint">还没有其他项目</li>
              ) : (
                recent
                  .filter((entry) => entry.id !== currentId)
                  .slice(0, 8)
                  .map((entry) => (
                    <li key={entry.id}>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void openProject(entry.id)}
                        className="flex w-full items-center gap-2 rounded-kerf-sm px-1.5 py-1.5 text-left transition hover:bg-kerf-hover disabled:opacity-40"
                      >
                        <span className="min-w-0 flex-1 truncate text-[11px] text-kerf-fg">{entry.name}</span>
                        <span className="kerf-mono shrink-0 text-[9px] text-kerf-faint">
                          {entry.hasScad ? "SCAD" : entry.hasAssembly ? "网格" : "空"}
                        </span>
                      </button>
                    </li>
                  ))
              )}
            </ul>
          </div>
        </>
      ) : null}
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
