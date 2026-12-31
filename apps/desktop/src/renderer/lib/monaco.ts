// The code editor, set up once. Loaded only when a file or a piece of code is first shown.
import * as monaco from "monaco-editor";
import EditorWorker from "monaco-editor/editor/editor.worker?worker";
import CssWorker from "monaco-editor/language/css/css.worker?worker";
import HtmlWorker from "monaco-editor/language/html/html.worker?worker";
import JsonWorker from "monaco-editor/language/json/json.worker?worker";
import TsWorker from "monaco-editor/language/typescript/ts.worker?worker";
import { useApp } from "@/state/app.ts";

const WORKERS: Record<string, new () => Worker> = { css: CssWorker, scss: CssWorker, less: CssWorker, html: HtmlWorker, handlebars: HtmlWorker, razor: HtmlWorker, json: JsonWorker, typescript: TsWorker, javascript: TsWorker };

self.MonacoEnvironment = { getWorker: (_, label) => new (WORKERS[label] ?? EditorWorker)() };

// One file at a time says nothing about its imports, so only mistakes in how the code is written are marked.
for (const language of [monaco.typescript.typescriptDefaults, monaco.typescript.javascriptDefaults]) {
  language.setDiagnosticsOptions({ noSemanticValidation: true, noSuggestionDiagnostics: true });
  language.setCompilerOptions({ ...language.getCompilerOptions(), jsx: monaco.typescript.JsxEmit.Preserve, target: monaco.typescript.ScriptTarget.ESNext, allowJs: true });
}

type Colours = Record<"text" | "quiet" | "comment" | "keyword" | "string" | "number" | "type" | "function" | "back" | "raised" | "line" | "select", string>;

function theme(name: string, base: "vs" | "vs-dark", c: Colours, extra: Record<string, string>) {
  const rule = (token: string, colour: string) => ({ token, foreground: colour.slice(1) });
  monaco.editor.defineTheme(name, {
    base, inherit: true,
    rules: [
      rule("", c.text), rule("comment", c.comment), rule("keyword", c.keyword), rule("string", c.string), rule("number", c.number), rule("regexp", c.string),
      rule("type", c.type), rule("type.identifier", c.type), rule("identifier.function", c.function), rule("tag", c.function), rule("metatag", c.keyword), rule("attribute.name", c.type), rule("attribute.value", c.string),
      rule("delimiter", c.text), rule("delimiter.html", c.quiet), rule("string.key.json", c.function), rule("string.value.json", c.string), rule("variable", c.text), rule("predefined", c.function), rule("annotation", c.keyword),
      rule("keyword.md", c.function), rule("string.link.md", c.type), rule("variable.md", c.type),
    ],
    colors: {
      "editor.background": c.back, "editor.foreground": c.text, "editorGutter.background": c.back, "editorLineNumber.foreground": c.quiet, "editorLineNumber.activeForeground": c.text,
      "editor.lineHighlightBackground": "#00000000", "editor.lineHighlightBorder": "#00000000", "editor.selectionBackground": c.select, "editorCursor.foreground": c.text,
      "editorWidget.background": c.raised, "editorWidget.border": c.line, "input.background": c.back, "input.border": c.line, "focusBorder": c.line,
      "editorIndentGuide.background1": "#00000000", "editorIndentGuide.activeBackground1": c.line, "scrollbar.shadow": "#00000000", "diffEditor.border": "#00000000", ...extra,
    },
  });
}

theme("keyser-dark", "vs-dark", { text: "#e2e2e0", quiet: "#6e6e6c", comment: "#7c7c7a", keyword: "#c69be0", string: "#a9c98a", number: "#e0a578", type: "#79c8bd", function: "#7fb6ea", back: "#181818", raised: "#2c2c2c", line: "#444444", select: "#3a4a5e" }, {
  "diffEditor.insertedLineBackground": "#22402a99", "diffEditor.removedLineBackground": "#4a242499", "diffEditor.insertedTextBackground": "#3b7247aa", "diffEditor.removedTextBackground": "#8a3f3caa",
});
theme("keyser-light", "vs", { text: "#1c1c1b", quiet: "#90908b", comment: "#75756f", keyword: "#8431b0", string: "#47781d", number: "#a9510f", type: "#0b766c", function: "#1f63b5", back: "#fcfcfb", raised: "#f1f1ef", line: "#c9c9c5", select: "#cfe0f3" }, {
  "diffEditor.insertedLineBackground": "#dff3e1", "diffEditor.removedLineBackground": "#fbe4e2", "diffEditor.insertedTextBackground": "#ade0b5", "diffEditor.removedTextBackground": "#f3bcb7",
});

const setTheme = () => monaco.editor.setTheme(useApp.getState().dark ? "keyser-dark" : "keyser-light");
setTheme();
useApp.subscribe((now, before) => {
  if (now.dark !== before.dark) setTheme();
});

export function languageOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  const fits = (l: monaco.languages.ILanguageExtensionPoint) => l.filenames?.some((f) => f.toLowerCase() === name) || l.extensions?.some((e) => name.endsWith(e.toLowerCase()));
  return monaco.languages.getLanguages().find(fits)?.id ?? "plaintext";
}

export { monaco };
