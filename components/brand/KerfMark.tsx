import { useId } from "react";

const BODY = "M112 66 196 108 196 192 112 234 28 192 28 108Z";
const KERF = "M-135.84 -130.85 105.62 -251.58 260.81 58.78 19.34 179.52Z";
const SEAM = "M112 150V234";

export function KerfMark({
  className = "",
  tone = "ink",
}: {
  className?: string;
  tone?: "ink" | "accent";
}) {
  const maskId = `kerf-mark-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;

  return (
    <svg viewBox="20 38 188 204" className={className} aria-hidden="true">
      <defs>
        <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width="256" height="256">
          <rect width="256" height="256" fill="#fff" />
          <path fill="#000" d={KERF} />
          <path fill="none" stroke="#000" strokeWidth="12" d={SEAM} />
        </mask>
      </defs>
      <circle cx="166" cy="80" r="34" fill={tone === "accent" ? "var(--kerf-sun)" : "currentColor"} />
      <path d={BODY} fill="currentColor" mask={`url(#${maskId})`} />
    </svg>
  );
}
