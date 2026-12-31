import { Copy } from "@phosphor-icons/react";
import { memo, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { DiffLines } from "@/components/DiffLines.tsx";
import { usePanes } from "@/state/panes.ts";

function openLink(href: string) {
  if (/^https?:\/\/(localhost|127\.0\.0\.1)[:/]/i.test(href)) usePanes.getState().openBrowser(href);
  else if (/^https?:/i.test(href)) void window.keyser.call("openLink", { url: href });
  // The model names files as links now and then: src/cart.ts, or src/cart.ts#L20.
  else if (!/^[a-z]+:/i.test(href) && !href.startsWith("#")) usePanes.getState().openFile(decodeURIComponent(href).replace(/^\.\//, "").replace(/(#.*|:\d+)$/, ""));
}

const textOf = (node: ReactNode): string => (typeof node === "string" ? node : Array.isArray(node) ? node.map(textOf).join("") : "");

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
  pre: ({ children }) => {
    const code = children as { props?: { className?: string; children?: ReactNode } } | undefined;
    const text = textOf(code?.props?.children).replace(/\n$/, "");
    const language = /language-(\S+)/.exec(code?.props?.className ?? "")?.[1] ?? "";
    return (
      <div className="code-block">
        <button className="icon-button" aria-label="Copy this code" onClick={() => void navigator.clipboard.writeText(text)}><Copy size={13} /></button>
        <DiffLines runs={[text.split("\n").map((line) => ({ sign: " ", text: line }))]} path={`x.${LANGUAGES[language] ?? language}`} />
      </div>
    );
  },
};
/** Names people give languages, as file endings. */
const LANGUAGES: Record<string, string> = { typescript: "ts", javascript: "js", python: "py", bash: "sh", shell: "sh", console: "sh", powershell: "ps1", rust: "rs", ruby: "rb", yml: "yaml", markdown: "md", csharp: "cs", "c++": "cpp", kotlin: "kt" };
const plugins = [remarkGfm];

export const Markdown = memo(({ text }: { text: string }) => <div className="prose"><ReactMarkdown remarkPlugins={plugins} components={parts}>{text}</ReactMarkdown></div>);
