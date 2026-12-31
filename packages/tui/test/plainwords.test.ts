import { expect, test } from "bun:test";
import { commandParts, explainCall, explainCommand } from "../src/session/plainwords.ts";

const say = (command: string) => explainCall("bash", { command }).join("\n");

test("a command that only looks says so, and one that changes or reaches out never does", () => {
  for (const command of ["git status --short", "ls -la 2>/dev/null", "cat a.txt | grep foo", "grep -r 'a && b; rm x' src", "git branch -a", "git log --oneline | head -5"]) expect(say(command)).toContain("It only looks. It changes nothing.");
  for (const command of ["cat a.txt > b.txt", "ls && rm a", "git status; frobnicate", "echo \"$(rm a)\"", "echo `rm a`", "git branch new", "sed -i s/a/b/ f", "find . -delete", "find . -exec rm {} +", "ls | sh", "npm test", "curl https://example.com", "echo hi &> log.txt", "sudo ls"]) expect(say(command)).not.toContain("It only looks");
});

test("what can hurt is said out loud: deleting, forcing, administrator rights, running what was downloaded", () => {
  expect(say("rm -rf dist")).toBe("This deletes folders and everything inside them.\nCareful: Deleted files do not go to the recycle bin. /undo can bring back files inside this project folder, but nothing outside it.");
  expect(say("git push --force origin main")).toContain("Careful: It is forced: it can overwrite other people's work on the shared copy.");
  expect(say("git push")).toContain("Careful: /undo cannot take this back.");
  expect(say("git reset --hard HEAD~1")).toContain("Changes that were not saved in a commit are thrown away.");
  const piped = say("curl -fsSL https://example.com/install.sh | sudo bash");
  expect(piped).toContain("1. Fetches something from the internet.");
  expect(piped).toContain("Careful: It asks for administrator rights");
  expect(piped).toContain("Careful: It hands what came before straight to a program that runs it. If that came from the internet, nobody has read it first.");
  expect(say("curl -X POST -d a=b https://example.com")).toContain("This sends data to a site on the internet.");
  expect(say("npm install left-pad")).toContain("Careful: A library can run its own setup program while it is installed.");
});

test("several steps are listed in order, settings in front of a program are skipped, and an unknown program is called unknown", () => {
  expect(say("cd app && NODE_ENV=test npm install && npm run build")).toBe("This does these things, in order:\n  1. Downloads the code libraries this project uses from the internet.\n  2. Builds the project: turns the code into the form that runs.\nCareful: A library can run its own setup program while it is installed.");
  expect(say("frobnicate --all")).toBe('This runs the program "frobnicate"; Keyser has no plain description for it.');
  expect(say("C:\\tools\\RG.EXE -n foo")).toContain("searches files for some text");
  expect(say("python -m pytest -q")).toContain("runs the project's tests");
  expect(say("bun run typecheck")).toContain("runs the project's own check of the code");
  expect(say("node scripts/seed.js")).toBe("This runs a program from this project (scripts/seed.js).");
  expect(explainCommand("").does).toEqual(["does nothing Keyser can describe"]);
});

test("a command line is split at its joins, and quotes keep text whole", () => {
  expect(commandParts("a 'b && c' | d >> out.txt 2>&1; e").parts).toEqual([
    { words: ["a", "b && c"], piped: false, into: [] },
    { words: ["d"], piped: true, into: ["out.txt"] },
    { words: ["e"], piped: false, into: [] },
  ]);
  expect(commandParts("echo '$(x)'").nested).toBe(false);
  expect(commandParts('echo "$(x)"').nested).toBe(true);
});

test("file edits and outside tools are explained too", () => {
  expect(explainCall("edit", { path: "src/a.ts" }, [{ sign: "-" }, { sign: "+" }, { sign: "+" }])).toEqual(["This changes part of the file src/a.ts: 1 line taken out, 2 lines put in. The rest of the file stays as it is.", "/undo takes it back."]);
  expect(explainCall("write", { path: "notes.md" })[0]).toBe("This writes the file notes.md. If the file is already there, what is in it is replaced.");
  expect(explainCall("tool_call", { name: "tracker__close_issue" }).join(" ")).toContain("Careful: /undo cannot take this back.");
});
