// The words setup uses when something goes wrong, and the first tasks it offers.
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { explain, firstTasks } from "../src/commands/onboard.ts";

test("a failed request is explained by what to do next, never by a raw status line", () => {
  expect(explain(new Error('HTTP 401 {"error":{"message": "Incorrect API key provided."}}'), "openai")).toEqual({ what: "openai refused the key. It said: Incorrect API key provided.", fix: "Sign in again with a fresh key, or pick another provider." });
  expect(explain(new Error("HTTP 404 not found"), "openai", "gpt-x").what).toBe("openai does not know the model gpt-x.");
  expect(explain(new Error("HTTP 429 slow down"), "groq").fix).toBe("Wait a moment and try again.");
  expect(explain(new Error("HTTP 503 overloaded"), "groq").fix).toContain("Nothing is wrong with your setup");
  expect(explain(new Error("The operation timed out."), "ollama").what).toBe("ollama did not answer in time.");
  for (const lost of ["fetch failed", "No connection to api.mistral.ai (ConnectionRefused). Tried 5 times over 15 seconds.", "The connection to api.mistral.ai dropped (ECONNRESET)"]) expect(explain(new Error(lost), "mistral").what).toBe("keyser could not reach mistral.");
  expect(explain(new Error('HTTP 400 {"error":{"message": "You exceeded your current quota"}}'), "openai").fix).toContain("Add credit");
});

test("the first tasks fit the folder: a tour and a fix for a project, something small to build for an empty one", () => {
  const empty = mkdtempSync(join(tmpdir(), "keyser-empty-"));
  expect(firstTasks(empty).map((t) => t.label)).toEqual(["Build something small here", "I will type my own"]);
  const project = mkdtempSync(join(tmpdir(), "keyser-project-"));
  writeFileSync(join(project, "main.js"), "");
  const tasks = firstTasks(project);
  expect(tasks.map((t) => t.label)).toEqual(["Show me around this project", "Run the tests and fix what fails", "Find something worth fixing", "I will type my own"]);
  // Typing your own sends nothing.
  expect(tasks.at(-1)!.value).toBe("");
});
