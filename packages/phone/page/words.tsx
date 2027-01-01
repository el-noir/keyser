// The agent's answers use a little Markdown. This draws the parts that matter on a small screen, as real elements and
// never as HTML from the text, so nothing the agent or a web page wrote can run here.
import type { ComponentChildren } from "preact";

function inline(text: string): ComponentChildren[] {
  const out: ComponentChildren[] = [];
  const pattern = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\[[^\]\n]+\]\(https?:\/\/[^\s)]+\))/g;
  let at = 0;
  for (const m of text.matchAll(pattern)) {
    if (m.index > at) out.push(text.slice(at, m.index));
    const part = m[0];
    if (part.startsWith("`")) out.push(<code>{part.slice(1, -1)}</code>);
    else if (part.startsWith("**")) out.push(<b>{part.slice(2, -2)}</b>);
    else {
      const [, label, href] = /^\[([^\]]+)\]\((.+)\)$/.exec(part)!;
      out.push(<a href={href} target="_blank" rel="noopener noreferrer">{label}</a>);
    }
    at = m.index + part.length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

export function Words({ text }: { text: string }) {
  const blocks: ComponentChildren[] = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; ) {
    const line = lines[i]!;
    if (line.startsWith("```")) {
      const code: string[] = [];
      for (i++; i < lines.length && !lines[i]!.startsWith("```"); i++) code.push(lines[i]!);
      i++;
      blocks.push(<pre>{code.join("\n")}</pre>);
    } else if (/^#{1,4}\s/.test(line)) {
      blocks.push(<h4>{inline(line.replace(/^#+\s+/, ""))}</h4>);
      i++;
    } else if (/^\s*([-*]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d/.test(line);
      const items: ComponentChildren[] = [];
      for (; i < lines.length && /^\s*([-*]|\d+[.)])\s+/.test(lines[i]!); i++) items.push(<li>{inline(lines[i]!.replace(/^\s*([-*]|\d+[.)])\s+/, ""))}</li>);
      blocks.push(ordered ? <ol>{items}</ol> : <ul>{items}</ul>);
    } else if (!line.trim()) i++;
    else {
      const para: string[] = [];
      for (; i < lines.length && lines[i]!.trim() && !/^(```|#{1,4}\s|\s*([-*]|\d+[.)])\s+)/.test(lines[i]!); i++) para.push(lines[i]!);
      blocks.push(<p>{inline(para.join("\n"))}</p>);
    }
  }
  return <div class="words">{blocks}</div>;
}
