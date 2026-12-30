// Picks the right access-token function for a signed-in provider.
import { accessToken as chatgptAccessToken } from "@agent-harness/core/auth/chatgpt.ts";
import { accessToken as claudeAccessToken } from "@agent-harness/core/auth/claude.ts";
import type { Credentials } from "@agent-harness/core/providers/registry.ts";

/** Returns a token function when the credential needs a sign-in, or undefined for key-based providers. */
export function tokenFor(creds: Credentials): (() => Promise<string>) | undefined {
  if (creds.auth === "chatgpt") return () => chatgptAccessToken();
  if (creds.auth === "claude") return () => claudeAccessToken();
  return undefined;
}
