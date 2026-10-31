import type { ReactNode } from "react";

function Inline({ text }: { text: string }) {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return (
    <>
      {parts.map((part, index) => {
        if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
          return (
            <code
              key={index}
              className="kerf-mono rounded-kerf-xs bg-kerf-alt px-1 py-0.5 text-[11.5px] text-kerf-fg"
            >
              {part.slice(1, -1)}
            </code>
          );
        }
        if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
          return (
            <strong key={index} className="font-semibold text-kerf-fg">
              {part.slice(2, -2)}
            </strong>
          );
        }
        return <span key={index}>{part}</span>;
      })}
    </>
  );
}

function TextBlock({ text }: { text: string }) {
  const lines = text.split(/\r?\n/);
  const nodes: ReactNode[] = [];
  let bullets: string[] = [];

  function flushBullets() {
    if (bullets.length === 0) return;
    nodes.push(
      <ul key={`ul-${nodes.length}`} className="space-y-1">
        {bullets.map((item, index) => (
          <li key={index} className="relative pl-4">
            <span className="absolute left-0 top-[10px] h-1 w-1 rounded-full bg-kerf-faint" />
            <Inline text={item} />
          </li>
        ))}
      </ul>,
    );
    bullets = [];
  }

  for (const line of lines) {
    const bullet = line.match(/^\s*[-*]\s+(.*)$/);
    if (bullet) {
      bullets.push(bullet[1]);
      continue;
    }
    flushBullets();
    if (line.trim()) {
      nodes.push(
        <p key={`p-${nodes.length}`} className="whitespace-pre-wrap break-words">
          <Inline text={line} />
        </p>,
      );
    }
  }
  flushBullets();

  return <div className="space-y-2">{nodes}</div>;
}

export default function RichText({ text }: { text: string }) {
  const blocks = text.split("```");
  return (
    <div className="space-y-2 text-[13.5px] leading-6 text-kerf-fg">
      {blocks.map((block, index) => {
        if (index % 2 === 1) {
          const body = block.replace(/^[^\n]*\n/, "").replace(/\n$/, "");
          return (
            <pre
              key={index}
              className="kerf-mono overflow-x-auto rounded-kerf-md border border-kerf-line bg-kerf-alt px-3 py-2 text-[11px] leading-5 text-kerf-fg"
            >
              {body}
            </pre>
          );
        }
        const visible = block.replace(/^\n+|\n+$/g, "");
        if (!visible) return null;
        return <TextBlock key={index} text={visible} />;
      })}
    </div>
  );
}
