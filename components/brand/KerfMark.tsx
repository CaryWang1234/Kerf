const BLADE = "M 20.00 140.38 L 217.36 68.55 L 236.00 96.15 L 233.93 114.09 L 222.99 146.01 L 195.98 127.90 L 185.03 159.83 L 158.03 141.72 L 147.08 173.64 L 120.07 155.53 L 109.13 187.45 L 82.12 169.35 L 36.58 185.92 Z";

export function KerfMark({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 256 256" className={className} aria-hidden="true">
      <circle cx="128" cy="128" r="120" fill="var(--kerf-sun)" />
      <g transform="translate(128 128) scale(0.84) translate(-128 -128)">
        <path d={BLADE} fill="#000" />
      </g>
    </svg>
  );
}