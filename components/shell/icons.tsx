import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement>;

function Glyph({ children, ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      {...props}
    >
      {children}
    </svg>
  );
}

export function IconImport(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M12 3v10" />
      <path d="m8 9 4 4 4-4" />
      <path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" />
    </Glyph>
  );
}

export function IconCube(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="m12 3 8 4.5v9L12 21l-8-4.5v-9z" />
      <path d="m4 7.5 8 4.5 8-4.5" />
      <path d="M12 12v9" />
    </Glyph>
  );
}

export function IconPrint(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M7 8V4h10v4" />
      <rect x="4" y="8" width="16" height="8" rx="2" />
      <path d="M7 16h10v4H7z" />
    </Glyph>
  );
}

export function IconChat(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M20 12a7 7 0 0 1-7 7H7l-3 2V12a7 7 0 0 1 7-7h2a7 7 0 0 1 7 7z" />
      <path d="M9 11h6" />
      <path d="M9 14h4" />
    </Glyph>
  );
}

export function IconPlus(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M12 5v14M5 12h14" />
    </Glyph>
  );
}

export function IconClose(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="m6 6 12 12M18 6 6 18" />
    </Glyph>
  );
}

export function IconRefresh(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M20 11a8 8 0 1 0-2.3 6.1" />
      <path d="M20 5v6h-6" />
    </Glyph>
  );
}

export function IconSearch(props: IconProps) {
  return (
    <Glyph {...props}>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4 4" />
    </Glyph>
  );
}

export function IconCheck(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="m5 12.5 4.2 4.2L19 7" />
    </Glyph>
  );
}

export function IconTasks(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M4 7h8" />
      <path d="M4 12h8" />
      <path d="M4 17h5" />
      <path d="m15.5 8.5 1.7 1.7 3.3-3.4" />
      <path d="m15.5 16.5 1.7 1.7 3.3-3.4" />
    </Glyph>
  );
}

export function IconArrowUp(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M12 19V5" />
      <path d="m6 11 6-6 6 6" />
    </Glyph>
  );
}

export function IconStop(props: IconProps) {
  return (
    <Glyph {...props}>
      <rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" stroke="none" />
    </Glyph>
  );
}

export function IconPaperclip(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="m20 11.5-7.6 7.6a5 5 0 0 1-7-7l8-8a3.3 3.3 0 0 1 4.7 4.7l-8 8a1.7 1.7 0 0 1-2.4-2.4l7.3-7.3" />
    </Glyph>
  );
}

export function IconChevronDown(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="m6 9 6 6 6-6" />
    </Glyph>
  );
}

export function IconTerminal(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="m5 7 4 5-4 5" />
      <path d="M12 17h7" />
    </Glyph>
  );
}

export function IconSun(props: IconProps) {
  return (
    <Glyph {...props}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4" />
    </Glyph>
  );
}

export function IconMoon(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />
    </Glyph>
  );
}

export function IconSliders(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
      <circle cx="15" cy="7" r="2" />
      <circle cx="9" cy="17" r="2" />
    </Glyph>
  );
}
