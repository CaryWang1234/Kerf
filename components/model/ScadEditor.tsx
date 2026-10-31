"use client";

import Editor, { loader, type Monaco } from "@monaco-editor/react";
import type { editor, languages } from "monaco-editor";
import { useTheme } from "@/lib/theme";

loader.config({ paths: { vs: "/monaco/vs" } });

const THEME_DARK = "kerf-codex-dark";
const THEME_LIGHT = "kerf-codex-light";
const FONT = "var(--font-kerf-mono)";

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

const SCAD_THEMES: Record<"dark" | "light", editor.IStandaloneThemeData> = {
  dark: {
    base: "vs-dark",
    inherit: true,
    rules: [
      { token: "comment", foreground: "777777", fontStyle: "italic" },
      { token: "keyword", foreground: "ffffff", fontStyle: "bold" },
      { token: "type", foreground: "d4d4d4" },
      { token: "number", foreground: "ffffff" },
      { token: "number.float", foreground: "ffffff" },
      { token: "string", foreground: "bdbdbd" },
      { token: "string.escape", foreground: "ffffff" },
      { token: "operator", foreground: "8a8a8a" },
      { token: "variable.predefined", foreground: "f0f0f0" },
      { token: "identifier", foreground: "dddddd" },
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
      "editorWidget.border": "#222222",
      "input.background": "#0a0a0a",
      "input.border": "#222222",
      "dropdown.background": "#0a0a0a",
      "scrollbarSlider.background": "#ffffff1a",
      "scrollbarSlider.hoverBackground": "#ffffff33",
      "scrollbarSlider.activeBackground": "#ffffff4d",
      "minimap.background": "#000000",
      "editorOverviewRuler.border": "#00000000",
    },
  },
  light: {
    base: "vs",
    inherit: true,
    rules: [
      { token: "comment", foreground: "8a8a8a", fontStyle: "italic" },
      { token: "keyword", foreground: "262626", fontStyle: "bold" },
      { token: "type", foreground: "4a4a4a" },
      { token: "number", foreground: "262626" },
      { token: "number.float", foreground: "262626" },
      { token: "string", foreground: "5c5c5c" },
      { token: "string.escape", foreground: "262626" },
      { token: "operator", foreground: "7a7a7a" },
      { token: "variable.predefined", foreground: "262626" },
      { token: "identifier", foreground: "3a3a3a" },
    ],
    colors: {
      "editor.background": "#ffffff",
      "editor.foreground": "#262626",
      "editorLineNumber.foreground": "#b3b3b3",
      "editorLineNumber.activeForeground": "#262626",
      "editor.selectionBackground": "#e5e5e5",
      "editor.inactiveSelectionBackground": "#f2f2f2",
      "editor.lineHighlightBackground": "#f7f7f7",
      "editorCursor.foreground": "#262626",
      "editorIndentGuide.background1": "#efefef",
      "editorIndentGuide.activeBackground1": "#d9d9d9",
      "editorGutter.background": "#ffffff",
      "editorWidget.background": "#ffffff",
      "editorWidget.border": "#e5e5e5",
      "input.background": "#ffffff",
      "input.border": "#e5e5e5",
      "dropdown.background": "#ffffff",
      "scrollbarSlider.background": "#2626261a",
      "scrollbarSlider.hoverBackground": "#26262633",
      "scrollbarSlider.activeBackground": "#2626264d",
      "minimap.background": "#ffffff",
      "editorOverviewRuler.border": "#00000000",
    },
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
  monaco.editor.defineTheme(THEME_DARK, SCAD_THEMES.dark);
  monaco.editor.defineTheme(THEME_LIGHT, SCAD_THEMES.light);
}

export interface ScadEditorProps {
  value: string;
  onChange: (next: string) => void;
}

export default function ScadEditor({ value, onChange }: ScadEditorProps) {
  const theme = useTheme();
  return (
    <Editor
      height="100%"
      language="scad"
      theme={theme === "light" ? THEME_LIGHT : THEME_DARK}
      value={value}
      beforeMount={configure}
      onChange={(next) => onChange(next ?? "")}
      options={EDITOR_OPTIONS}
      loading={
        <div className="kerf-mono flex h-full items-center justify-center text-[11px] text-kerf-muted">
          正在加载编辑器…
        </div>
      }
    />
  );
}
