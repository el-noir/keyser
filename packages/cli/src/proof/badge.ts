// The badge that goes with a shared receipt. There is one for work proved test-first and one for work that passed a
// check, and none for work that proved nothing: a badge is only ever made from a receipt's own result.
import type { Receipt } from "./receipt.ts";

export const BADGE_HOME = "https://github.com/el-noir/keyser";
const BADGES = {
  "fail-first": { file: "proved.svg", label: "Proved by Keyser", words: "proved, test first", colour: "#2da44e" },
  proved: { file: "checked.svg", label: "Checked by Keyser", words: "checked", colour: "#0969da" },
} as const;

type Badged = keyof typeof BADGES;
export const hasBadge = (result: Receipt["result"]): result is Badged => result in BADGES;

/** The badge as a picture: "keyser" on the left, the result on the right. */
export function badgeSvg(result: Badged): string {
  const { label, words, colour } = BADGES[result];
  // Verdana at 11px is close to 6.6px a letter; the numbers only have to leave even margins.
  const width = (text: string) => Math.round(text.length * 6.6) + 12;
  const [left, right] = [width("keyser"), width(words)];
  const text = (x: number, s: string) => `<text x="${x}" y="15" fill="#010101" fill-opacity=".3">${s}</text><text x="${x}" y="14">${s}</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${left + right}" height="20" role="img" aria-label="${label}: ${words}"><title>${label}: ${words}</title><clipPath id="r"><rect width="${left + right}" height="20" rx="3"/></clipPath><g clip-path="url(#r)"><rect width="${left}" height="20" fill="#24292f"/><rect x="${left}" width="${right}" height="20" fill="${colour}"/></g><g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11">${text(left / 2, "keyser")}${text(left + right / 2, words)}</g></svg>\n`;
}

/** Where the picture is served from, once it is on the main branch. */
export const badgeUrl = (result: Badged) => `https://raw.githubusercontent.com/el-noir/keyser/main/assets/badges/${BADGES[result].file}`;

/** The badge as one line of Markdown that links to Keyser, or nothing when the work proved nothing. */
export function badgeMarkdown(result: Receipt["result"]): string {
  return hasBadge(result) ? `[![${BADGES[result].label}](${badgeUrl(result)})](${BADGE_HOME})` : "";
}

/** The badge as a link holding the picture itself, for a page that must work with no network. */
export function badgeHtml(result: Receipt["result"]): string {
  return hasBadge(result) ? `<a href="${BADGE_HOME}" title="${BADGES[result].label}">${badgeSvg(result).trim()}</a>` : "";
}

/** Every badge file under assets/badges, by name. A test keeps the files equal to this. */
export const badgeFiles = (): Record<string, string> => Object.fromEntries((Object.keys(BADGES) as Badged[]).map((r) => [BADGES[r].file, badgeSvg(r)]));
