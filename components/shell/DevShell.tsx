import type { ButtonHTMLAttributes, ReactNode } from "react";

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

export default function DevShell({ title, eyebrow, actions, status, children }: DevShellProps) {
  return (
    <div className="flex h-screen flex-col bg-black text-white">
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-neutral-800 px-4">
        <div className="flex min-w-0 items-center gap-3">
          <span className="kerf-mono text-[11px] font-semibold tracking-[0.32em] text-white">
            KERF
          </span>
          <span className="h-4 w-px bg-neutral-800" />
          <span className="truncate text-sm text-neutral-100">{title}</span>
          {eyebrow ? (
            <span className="kerf-mono shrink-0 text-[10px] tracking-[0.18em] text-neutral-500">
              {eyebrow}
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-2">{actions}</div>
      </header>

      <div className="min-h-0 flex-1">{children}</div>

      <footer className="kerf-mono flex h-7 shrink-0 items-center gap-5 overflow-hidden border-t border-neutral-800 px-4 text-[10px] tracking-wide text-neutral-500">
        {status?.map((item) => (
          <span key={item.label} className="flex shrink-0 items-center gap-1.5">
            <span className="text-neutral-600">{item.label}</span>
            <span
              className={
                item.tone === "error"
                  ? "text-red-400"
                  : item.tone === "strong"
                    ? "text-white"
                    : "text-neutral-300"
              }
            >
              {item.value}
            </span>
          </span>
        ))}
      </footer>
    </div>
  );
}

export function ToolButton({
  variant = "ghost",
  className = "",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "ghost" }) {
  const base =
    "kerf-mono inline-flex h-8 items-center justify-center gap-2 rounded-sm px-3 text-[11px] uppercase tracking-[0.12em] transition disabled:cursor-not-allowed disabled:opacity-40";
  const style =
    variant === "primary"
      ? "bg-white text-black hover:bg-neutral-200"
      : "border border-neutral-800 bg-black text-neutral-300 hover:border-neutral-600 hover:text-white";
  return <button type="button" className={`${base} ${style} ${className}`} {...props} />;
}
