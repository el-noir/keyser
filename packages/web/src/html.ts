// Turns a web page into text a model can read: headings, links, lists and code survive, everything else is dropped.
// It is a tolerant scanner, not a browser. Pages that build themselves with JavaScript come out nearly empty; the
// caller says so.

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", copy: "©", middot: "·", laquo: "«", raquo: "»", bull: "•", trade: "™", reg: "®" };

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (whole, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[body.toLowerCase()] ?? whole;
  });
}

/** Elements whose content is never shown to a reader. */
const HIDDEN = "title|script|style|noscript|svg|template|iframe|head|select|button|form|canvas|object|embed";
/** Page furniture, dropped when the page marks its main content. */
const FURNITURE = "nav|header|footer|aside";
const BLOCK = new Set(["p", "div", "section", "article", "main", "ul", "ol", "table", "tr", "blockquote", "figure", "figcaption", "dl", "dt", "dd", "details", "summary", "hr", "address", "fieldset"]);

const stripElements = (html: string, names: string) => html.replace(new RegExp(`<(${names})\\b(?:"[^"]*"|'[^']*'|[^'">])*>[\\s\\S]*?</\\1\\s*>`, "gi"), " ");
const attr = (tag: string, name: string) => new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag)?.slice(1).find((v) => v !== undefined);

export function pageTitle(html: string): string {
  const raw = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "";
  return decodeEntities(raw.replace(/\s+/g, " ").trim());
}

/** The largest <main> or <article>, when the page has one that holds real text. */
function mainContent(html: string): string | undefined {
  let best: string | undefined;
  for (const m of html.matchAll(/<(main|article)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi)) {
    if (!best || m[2]!.length > best.length) best = m[2]!;
  }
  return best && best.replace(/<[^>]+>/g, "").trim().length > 200 ? best : undefined;
}

export function htmlToText(html: string, baseUrl?: string): string {
  let body = stripElements(html.replace(/<!--[\s\S]*?-->/g, " "), HIDDEN);
  const main = mainContent(body);
  body = main ?? stripElements(body, FURNITURE);

  const absolute = (href: string) => {
    try {
      return baseUrl ? new URL(href, baseUrl).href : href;
    } catch {
      return href;
    }
  };

  let out = "";
  let pre = 0;
  let link: { href: string; start: number } | undefined;
  const listDepth: string[] = [];
  const text = (raw: string) => {
    const decoded = decodeEntities(raw);
    if (pre) out += decoded;
    else {
      const squashed = decoded.replace(/\s+/g, " ");
      // One space between words is enough, however many tags the page put between them.
      out += out === "" || /[ \n]$/.test(out) ? squashed.replace(/^ /, "") : squashed;
    }
  };
  const breakLine = (n = 1) => {
    out = out.replace(/[ \t]+$/, "");
    const have = /\n*$/.exec(out)![0].length;
    if (out && have < n) out += "\n".repeat(n - have);
  };

  // An attribute value may hold a ">", so quoted values are skipped whole.
  const re = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b((?:"[^"]*"|'[^']*'|[^'">])*)>|([^<]+)|(<)/g;
  for (let m = re.exec(body); m; m = re.exec(body)) {
    if (m[4] !== undefined) { text(m[4]); continue; }
    if (m[5] !== undefined) { text("<"); continue; }
    const closing = m[1] === "/";
    const tag = m[2]!.toLowerCase();
    if (tag === "pre") {
      breakLine(closing ? 1 : 2);
      out += closing ? "```" : "```\n";
      pre = Math.max(0, pre + (closing ? -1 : 1));
      if (closing) breakLine(2);
    } else if (tag === "br") {
      out += "\n";
    } else if (/^h[1-6]$/.test(tag)) {
      breakLine(2);
      if (!closing) out += "#".repeat(Number(tag[1])) + " ";
    } else if (tag === "li") {
      if (!closing) {
        breakLine(1);
        out += "  ".repeat(Math.max(0, listDepth.length - 1)) + "- ";
      }
    } else if (tag === "ul" || tag === "ol") {
      if (closing) listDepth.pop();
      else listDepth.push(tag);
      breakLine(listDepth.length ? 1 : 2);
    } else if (tag === "td" || tag === "th") {
      if (closing) out += " | ";
    } else if (tag === "a") {
      if (!closing) {
        const href = attr(m[3]!, "href");
        link = href && !/^(#|javascript:|mailto:)/i.test(href) ? { href: absolute(decodeEntities(href)), start: out.length } : undefined;
      } else if (link) {
        const label = out.slice(link.start).trim();
        // A link whose text is its own address, or nothing, adds only noise.
        if (label && label !== link.href) out = `${out.slice(0, link.start)}[${label}](${link.href})`;
        link = undefined;
      }
    } else if (tag === "img") {
      const alt = attr(m[3]!, "alt");
      if (alt?.trim()) text(`[image: ${alt.trim()}]`);
    } else if (tag === "code" && !pre) {
      out += "`";
    } else if (BLOCK.has(tag)) {
      breakLine(tag === "tr" || tag === "dt" || tag === "dd" ? 1 : 2);
    }
  }
  return out
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/, "").replace(/( \| )+$/, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
