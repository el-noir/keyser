import { expect, test } from "bun:test";
import { systemTrouble } from "../src/words.ts";

test("what the system says about a file is put in plain words, and everything else is left alone", () => {
  const full = "The disk is full. Free some space and try again.";
  expect(systemTrouble(Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" }))).toBe(full);
  // Once it has crossed the line between two programs, only the words are left of it.
  expect(systemTrouble("ENOSPC: no space left on device, write")).toBe(full);
  for (const other of [new Error("The model is overloaded."), "ABC: no such code", undefined, { code: 13 }, "constructor"]) expect(systemTrouble(other)).toBeUndefined();
});
