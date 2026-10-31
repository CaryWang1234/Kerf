"use client";

import Editor, { loader, type Monaco } from "@monaco-editor/react";
import type { editor, languages } from "monaco-editor";

loader.config({ paths: { vs: "/monaco/vs" } });

const THEME = "kerf-codex";
const FONT = 'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace';

const SCAD_LANGUAGE: languages.IMonarchLanguage = {
  defaultToken: "",
  keywords: [
    "module",
    "function",
    "if",
    "else",
    "for",
    "intersection_for",
    "let",
    "include",
    "use",
    "echo",
    "assert",
  ],
  builtins: [
    "cube",
    "sphere",
    "cylinder",
    "polyhedron",
    "translate",
    "rotate",
    "scale",
    "mirror",
    "resize",
    "union",
    "difference",
    "intersection",
    "hull",
    "minkowski",
    "linear_extrude",
    "rotate_extrude",
    "offset",
    "circle",
    "square",
    "polygon",
    "text",
    "import",
    "surface",
    "projection",
    "children",
  ],
  tokenizer: {
    root: [
      [/\/\/.*$/, "comment"],
      [/\/\*/, "comment", "@comment"],
      [/\$[A-Za-z_]\w*/, "variable.predefined"],
      [
        /[A-Za-z_]\w*/,
        {
          cases: {
            "@keywords": "keyword",
            "@builtins": "type",
            "@default": "identifier",
          },
        },
      ],
      [/\d*\.\d+([eE][-+]?\d+)?/, "number.float"],
      [/\d+/, "number"],
      [/"/, { token: "string.quote", bracket: "@open", next: "@string" }],
      [/[{}()[\]]/, "@brackets"],
      [/[=+\-*/%<>&|!?:;,]/, "operator"],
    ],
    comment: [
      [/[^/*]+/, "comment"],
      [/\*\//, "comment", "@pop"],
      [/[/*]/, "comment"],
    ],
    string: [
      [/[^\\"]+/, "string"],
      [/\\./, "string.escape"],
      [/"/, { token: "string.quote", bracket: "@close", next: "@pop" }],
    ],
  },
};

const SCAD_CONFIGURATION: languages.LanguageConfiguration = {
  comments: { lineComment: "//", blockComment: ["/*", "*/"] },
  brackets: [
    ["{", "}"],
    ["[", "]"],
    ["(", ")"],
  ],
  autoClosingPairs: [
    { open: "{", close: "}" },
    { open: "[", close: "]" },
    { open: "(", close: ")" },
    { open: '"', close: '"' },
  ],
  surroundingPairs: [
    { open: "{", close: "}" },
    { open: "[", close: "]" },
    { open: "(", close: ")" },
    { open: '"', close: '"' },
  ],
};

const SCAD_THEME: editor.IStandaloneThemeData = {
  base: "vs-dark",
  inherit: true,
  rules: [
    { token: "comment", foreground: "6b6b6b", fontStyle: "italic" },
    { token: "keyword", foreground: "ffffff", fontStyle: "bold" },
    { token: "type", foreground: "d4d4d4" },
    { token: "number", foreground: "ffffff" },
    { token: "number.float", foreground: "ffffff" },
    { token: "string", foreground: "bdbdbd" },
    { token: "string.escape", foreground: "ffffff" },
    { token: "operator", foreground: "9a9a9a" },
    { token: "variable.predefined", foreground: "e5e5e5" },
    { token: "identifier", foreground: "e5e5e5" },
  ],
  colors: {
    "editor.background": "#000000",
    "editor.foreground": "#ffffff",
    "editorLineNumber.foreground": "#4d4d4d",
    "editorLineNumber.activeForeground": "#ffffff",
    "editor.selectionBackground": "#333333",
    "editor.inactiveSelectionBackground": "#1f1f1f",
    "editor.lineHighlightBackground": "#0a0a0a",
    "editorCursor.foreground": "#ffffff",
    "editorIndentGuide.background1": "#1a1a1a",
    "editorIndentGuide.activeBackground1": "#333333",
    "editorGutter.background": "#000000",
    "editorWidget.background": "#0a0a0a",
    "editorWidget.border": "#262626",
    "input.background": "#0a0a0a",
    "input.border": "#262626",
    "dropdown.background": "#0a0a0a",
    "scrollbarSlider.background": "#ffffff1a",
    "scrollbarSlider.hoverBackground": "#ffffff33",
    "scrollbarSlider.activeBackground": "#ffffff4d",
    "minimap.background": "#000000",
    "editorOverviewRuler.border": "#00000000",
  },
};

const EDITOR_OPTIONS: editor.IStandaloneEditorConstructionOptions = {
  minimap: { enabled: false },
  fontSize: 12.5,
  fontFamily: FONT,
  fontLigatures: false,
  lineHeight: 20,
  padding: { top: 16, bottom: 16 },
  scrollBeyondLastLine: false,
  smoothScrolling: true,
  cursorBlinking: "smooth",
  cursorSmoothCaretAnimation: "on",
  renderLineHighlight: "line",
  renderLineHighlightOnlyWhenFocus: false,
  lineNumbersMinChars: 3,
  glyphMargin: false,
  folding: false,
  overviewRulerLanes: 0,
  hideCursorInOverviewRuler: true,
  automaticLayout: true,
  tabSize: 4,
  insertSpaces: true,
  wordWrap: "off",
  scrollbar: {
    verticalScrollbarSize: 8,
    horizontalScrollbarSize: 8,
    useShadows: false,
  },
  guides: { indentation: false },
  bracketPairColorization: { enabled: false },
  stickyScroll: { enabled: false },
  contextmenu: false,
  quickSuggestions: false,
  suggestOnTriggerCharacters: false,
  parameterHints: { enabled: false },
};

function configure(monaco: Monaco) {
  const hasScad = monaco.languages
    .getLanguages()
    .some((language: { id: string }) => language.id === "scad");
  if (!hasScad) {
    monaco.languages.register({ id: "scad" });
    monaco.languages.setLanguageConfiguration("scad", SCAD_CONFIGURATION);
    monaco.languages.setMonarchTokensProvider("scad", SCAD_LANGUAGE);
  }
  monaco.editor.defineTheme(THEME, SCAD_THEME);
}

export interface ScadEditorProps {
  value: string;
  onChange: (next: string) => void;
}

export default function ScadEditor({ value, onChange }: ScadEditorProps) {
  return (
    <Editor
      height="100%"
      language="scad"
      theme={THEME}
      value={value}
      beforeMount={configure}
      onChange={(next) => onChange(next ?? "")}
      options={EDITOR_OPTIONS}
      loading={
        <div className="kerf-mono flex h-full items-center justify-center text-[11px] text-neutral-500">
          正在加载编辑器…
        </div>
      }
    />
  );
}
