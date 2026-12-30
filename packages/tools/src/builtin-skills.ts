// The skills in the repository's skills/ folder, carried inside the program so they work with nothing installed.
// Each is imported as text, never read from disk, because the one-file build has no source tree beside it.
import codeReview from "../../../skills/code-review/SKILL.md" with { type: "text" };
import commitMessage from "../../../skills/commit-message/SKILL.md" with { type: "text" };
import debugging from "../../../skills/debugging/SKILL.md" with { type: "text" };
import releaseNotes from "../../../skills/release-notes/SKILL.md" with { type: "text" };
import securityReview from "../../../skills/security-review/SKILL.md" with { type: "text" };

/** Folder name under skills/ and the text of its SKILL.md. */
export const BUILTIN_SKILL_TEXT: Record<string, string> = {
  "code-review": codeReview,
  "commit-message": commitMessage,
  debugging,
  "release-notes": releaseNotes,
  "security-review": securityReview,
};
