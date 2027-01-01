import { memo, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { DiffLines } from "@/components/DiffLines.tsx";
import { FileIcon } from "@/components/FileIcon.tsx";
import { nameOf } from "@/lib/words.ts";
import { usePanes } from "@/state/panes.ts";
import { CopyButton } from "./CopyButton.tsx";
import { fileNamed, useProjectFiles } from "./projectFiles.ts";
import { useSmooth } from "./smooth.ts";

function openLink(href: string) {
  if (/^https?:\/\/(localhost|127\.0\.0\.1)[:/]/i.test(href)) usePanes.getState().openBrowser(href);
  else if (/^https?:/i.test(href)) void window.keyser.call("openLink", { url: href });
  // The model names files as links now and then: src/cart.ts, or src/cart.ts#L20.
  else if (!/^[a-z]+:/i.test(href) && !href.startsWith("#")) usePanes.getState().openFile(decodeURIComponent(href).replace(/^\.\//, "").replace(/(#.*|:\d+)$/, ""));
}

const textOf = (node: ReactNode): string => (typeof node === "string" ? node : Array.isArray(node) ? node.map(textOf).join("") : "");

/** Code inside a sentence. When it names a file of the project, it opens that file. */
function Inline({ children }: { children?: ReactNode }) {
  const text = textOf(children);
  const path = useProjectFiles((s) => fileNamed(text, s.files));
  if (!path) return <code>{children}</code>;
  return <code className="file" role="link" tabIndex={0} title={`Open ${path}`} onClick={() => usePanes.getState().openFile(path)} onKeyDown={(e) => e.key === "Enter" && usePanes.getState().openFile(path)}><FileIcon name={nameOf(path)} />{children}</code>;
}

const parts: Components = {
  a: ({ href = "", children }) => <a href={href} title={href} onClick={(e) => {
    e.preventDefault();
    openLink(href);
  }}>{children}</a>,
  // A picture from the web would tell its server that this conversation was read.
  img: ({ alt, src }) => <a href={String(src)} onClick={(e) => {
    e.preventDefault();
    openLink(String(src));
  }}>{alt || "picture"}</a>,
  code: ({ className, children }) => (className || textOf(children).includes("\n") ? <code className={className}>{children}</code> : <Inline>{children}</Inline>),
  table: ({ children }) => <div className="table"><table>{children}</table></div>,
  pre: ({ children }) => {
    const code = children as { props?: { className?: string; children?: ReactNode } } | undefined;
    const text = textOf(code?.props?.children).replace(/\n$/, "");
    const language = /language-(\S+)/.exec(code?.props?.className ?? "")?.[1] ?? "";
    const rows = text.split("\n");
    return (
      <div className="code-block">
        <header><span>{NAMES[language] ?? language}</span><span className="space" />{rows.length > 1 && <span className="count">{rows.length} lines</span>}<CopyButton text={text} what="this code" /></header>
        <DiffLines runs={[rows.map((line) => ({ sign: " ", text: line }))]} path={`x.${LANGUAGES[language] ?? language}`} />
      </div>
    );
  },
};
/** Names people give languages, as file endings. */
const LANGUAGES: Record<string, string> = { typescript: "ts", javascript: "js", python: "py", bash: "sh", shell: "sh", console: "sh", powershell: "ps1", rust: "rs", ruby: "rb", yml: "yaml", markdown: "md", csharp: "cs", "c++": "cpp", kotlin: "kt" };
/** And as people read them. */
const NAMES: Record<string, string> = {
  ts: "TypeScript", typescript: "TypeScript", tsx: "TypeScript", js: "JavaScript", javascript: "JavaScript", jsx: "JavaScript", py: "Python", python: "Python", sh: "Shell", bash: "Shell", shell: "Shell", console: "Shell", zsh: "Shell",
  powershell: "PowerShell", ps1: "PowerShell", json: "JSON", yaml: "YAML", yml: "YAML", html: "HTML", css: "CSS", sql: "SQL", rust: "Rust", rs: "Rust", go: "Go", java: "Java", md: "Markdown", markdown: "Markdown", diff: "Diff", toml: "TOML",
  c: "C", cpp: "C++", "c++": "C++", cs: "C#", csharp: "C#", rb: "Ruby", ruby: "Ruby", php: "PHP", swift: "Swift", kotlin: "Kotlin", kt: "Kotlin", text: "Text", txt: "Text",
};
const plugins = [remarkGfm];

/** `live` marks an answer that is still being written. */
export const Markdown = memo(({ text, live, quiet }: { text: string; live?: boolean; quiet?: boolean }) => {
  const shown = useSmooth(text, Boolean(live));
  return <div className={`prose${live ? " live" : ""}${quiet ? " quiet" : ""}`}><ReactMarkdown remarkPlugins={plugins} components={parts}>{shown}</ReactMarkdown></div>;
});
