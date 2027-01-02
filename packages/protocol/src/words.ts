// What the system says about a file, as a person would. Used on both sides of the line: by the app's own process and
// by the programs it starts.
const WHY: Record<string, string> = {
  ENOSPC: "The disk is full. Free some space and try again.",
  EDQUOT: "Your space on this disk is used up. Free some space and try again.",
  EROFS: "This disk can only be read, so nothing was changed.",
  EACCES: "This computer does not let Keyser do that. The file or its folder is protected.",
  EPERM: "This computer does not let Keyser do that. The file is protected, or another program is using it.",
  EBUSY: "Another program is using that file. Close it there and try again.",
  EMFILE: "This computer has too many files open at once. Close a few programs and try again.",
  ENFILE: "This computer has too many files open at once. Close a few programs and try again.",
  EIO: "The disk did not answer as it should. If it is a removable one, see that it is still connected.",
  ENAMETOOLONG: "That name is too long.",
};

/** Plain words for what went wrong, when it is one of these. By its code, or by how such a message begins. */
export function systemTrouble(e: unknown): string | undefined {
  const given = (e as { code?: unknown } | undefined)?.code;
  const code = typeof given === "string" ? given : /^([A-Z]{3,}): /.exec(e instanceof Error ? e.message : String(e))?.[1];
  return code !== undefined && Object.hasOwn(WHY, code) ? WHY[code] : undefined;
}
