import { useId } from "react";

const LEFT = "M120 44 48 84V172L120 211.6Z";
const RIGHT = "M136 44.4 208 84V172L136 211.6Z";
const SEAMS = "M48 84L120 120M208 84L136 120";

export function KerfMark({ className = "" }: { className?: string }) {
  const maskId = `kerf-mark-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;

  return (
    <svg
      viewBox="48 44 160 167.6"
      className={className}
      fill="currentColor"
      aria-hidden="true"
    >
      <defs>
        <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width="256" height="256">
          <path fill="#fff" d={LEFT} />
          <path fill="#fff" d={RIGHT} />
          <path fill="none" stroke="#000" strokeWidth="10" d={SEAMS} />
        </mask>
      </defs>
      <g mask={`url(#${maskId})`}>
        <path d={LEFT} />
        <path d={RIGHT} />
      </g>
    </svg>
  );
}
