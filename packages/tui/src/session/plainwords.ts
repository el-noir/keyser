// Plain words for what the agent is about to do, for people who do not write code. Nothing here is the model's word:
// each line is looked up from the command itself, so a model cannot talk a risky step into sounding harmless.
// A command this file does not know is said to be unknown. It is never guessed at.

export type Words = "plain" | "technical";
export const WORDS: Words[] = ["plain", "technical"];

export interface Explained {
  /** One line for each thing the command does, in order. */
  does: string[];
  /** What the reader should know before saying yes. */
  cautions: string[];
  /** True only when every part is known and none of them changes anything. */
  onlyLooks: boolean;
}

type Kind = "looks" | "changes" | "runs" | "outside" | "unknown";
interface Entry {
  says: string;
  kind: Kind;
  caution?: string;
}

const UNDO_INSIDE = "/undo can bring back files inside this project folder, but nothing outside it.";
const NOT_UNDONE = "/undo cannot take this back.";
const LIBRARIES = "A library can run its own setup program while it is installed.";

const looks = (says: string): Entry => ({ says, kind: "looks" });
const changes = (says: string, caution?: string): Entry => ({ says, kind: "changes", ...(caution ? { caution } : {}) });
const runs = (says: string, caution?: string): Entry => ({ says, kind: "runs", ...(caution ? { caution } : {}) });
const outside = (says: string, caution?: string): Entry => ({ says, kind: "outside", ...(caution ? { caution } : {}) });

const TESTS = runs("runs the project's tests, which are small programs that check the code does what it should");
const INSTALL = outside("downloads the code libraries this project uses from the internet", LIBRARIES);
const SYSTEM_INSTALL = outside("installs a program on this computer, for every project and not only this one", NOT_UNDONE);
const BUILD = runs("builds the project: turns the code into the form that runs");
const CHECK = looks("checks the code for mistakes without running it");
const SHOWS = looks("shows what is inside a file");
const DELETE = changes("deletes files", `Deleted files do not go to the recycle bin. ${UNDO_INSIDE}`);

/** By program, or by program and its first word. The longer name is looked up first. */
export const KNOWN: Record<string, Entry> = {
  ls: looks("lists the files in a folder"), dir: looks("lists the files in a folder"), tree: looks("lists the files in a folder and the folders inside it"),
  cat: SHOWS, type: SHOWS, head: SHOWS, tail: SHOWS, less: SHOWS, more: SHOWS, bat: SHOWS, "get-content": SHOWS,
  grep: looks("searches files for some text"), rg: looks("searches files for some text"), findstr: looks("searches files for some text"), "select-string": looks("searches files for some text"),
  find: looks("looks for files by name"), fd: looks("looks for files by name"),
  pwd: looks("says which folder it is in"), echo: looks("prints some text"), which: looks("says where a program is installed"), where: looks("says where a program is installed"),
  whoami: looks("says which user account is in use"), date: looks("says the date and time"), wc: looks("counts lines or words"), sort: looks("puts lines in order"), uniq: looks("drops repeated lines"),
  diff: looks("compares two files"), stat: looks("shows details of a file, such as its size"), du: looks("measures how much space files take"), df: looks("shows how full the disk is"),
  ps: looks("lists the programs that are running"), printenv: looks("shows this computer's settings for programs"), test: looks("checks whether a file exists"), true: looks("does nothing"),
  sed: looks("reads text and prints it with changes, leaving the file as it is"), awk: looks("picks parts out of text and prints them"), jq: looks("picks parts out of a data file and prints them"),
  cd: looks("moves to another folder"), sleep: looks("waits a moment"),
  mkdir: changes("makes a new folder"), touch: changes("makes an empty file, or marks a file as just changed"),
  cp: changes("copies files"), copy: changes("copies files"), mv: changes("moves or renames files"), move: changes("moves or renames files"), ren: changes("renames a file"),
  rm: DELETE, del: DELETE, rmdir: DELETE, "remove-item": DELETE,
  chmod: changes("changes who may read, change or run a file"), chown: changes("changes which user account owns a file"),
  ln: changes("makes a shortcut to a file"), tar: changes("packs files into one archive, or unpacks one"), unzip: changes("unpacks an archive of files"), zip: changes("packs files into one archive"),
  kill: changes("stops a running program"), pkill: changes("stops running programs by name"), taskkill: changes("stops a running program"),

  "git status": looks("asks git, the tool that keeps the project's history, which files have changed"),
  "git diff": looks("shows what changed in the files since the last saved point"),
  "git log": looks("shows the project's history of saved points"), "git show": looks("shows one saved point from the project's history"), "git blame": looks("shows who last changed each line of a file"),
  "git branch": looks("lists the versions (branches) of the project kept side by side"), "git remote": looks("shows where the shared copy of the project lives"),
  "git add": changes("marks changes to go into the next saved point"),
  "git commit": changes("saves a point in the project's history (a commit), on this computer only"),
  "git push": outside("sends your saved changes to the shared copy of the project, for example on GitHub, where other people can see them", NOT_UNDONE),
  "git pull": outside("downloads the latest changes from the shared copy of the project and combines them with yours"),
  "git fetch": outside("downloads the latest changes from the shared copy of the project, without touching your files"),
  "git clone": outside("downloads a whole project from the internet into a new folder"),
  "git checkout": changes("switches to another version (branch) of the project, or puts files back as they were"),
  "git switch": changes("switches to another version (branch) of the project"),
  "git restore": changes("puts files back as they were at the last saved point", "Changes in those files that were not saved are lost."),
  "git reset": changes("moves the project back to an earlier saved point"),
  "git clean": changes("deletes files that git does not know about", `It deletes them for good. ${UNDO_INSIDE}`),
  "git stash": changes("puts your unsaved changes aside, to bring back later"),
  "git merge": changes("combines another version (branch) of the project into this one"), "git rebase": changes("replays your saved points on top of another version of the project"),
  "git rm": changes("deletes files and tells git they are gone"), "git mv": changes("moves or renames files and tells git"), "git tag": changes("puts a name on a saved point, usually for a release"),
  "git init": changes("starts keeping a history for this folder"), "git config": changes("changes a git setting"),

  "npm test": TESTS, "pnpm test": TESTS, "yarn test": TESTS, "bun test": TESTS, pytest: TESTS, jest: TESTS, vitest: TESTS, mocha: TESTS, rspec: TESTS, phpunit: TESTS,
  "go test": TESTS, "cargo test": TESTS, "dotnet test": TESTS, "mvn test": TESTS, "gradle test": TESTS, "make test": TESTS, "deno test": TESTS,
  "npm install": INSTALL, "npm i": INSTALL, "npm ci": INSTALL, "npm add": INSTALL, "pnpm install": INSTALL, "pnpm i": INSTALL, "pnpm add": INSTALL, "yarn install": INSTALL, "yarn add": INSTALL,
  "bun install": INSTALL, "bun i": INSTALL, "bun add": INSTALL, "pip install": INSTALL, "pip3 install": INSTALL, "uv add": INSTALL, "uv sync": INSTALL, "poetry install": INSTALL, "poetry add": INSTALL,
  "cargo add": INSTALL, "go get": INSTALL, "gem install": INSTALL, "bundle install": INSTALL, "composer install": INSTALL, "composer require": INSTALL, "dotnet restore": INSTALL,
  "npm publish": outside("publishes this project on the internet for anyone to download", NOT_UNDONE), "cargo publish": outside("publishes this project on the internet for anyone to download", NOT_UNDONE),
  "npm build": BUILD, "cargo build": BUILD, "go build": BUILD, "dotnet build": BUILD, make: BUILD, cmake: BUILD, "bun build": BUILD, "mvn package": BUILD, "gradle build": BUILD,
  tsc: CHECK, eslint: CHECK, ruff: CHECK, mypy: CHECK, pyright: CHECK, "cargo check": CHECK, "cargo clippy": CHECK, "go vet": CHECK, shellcheck: CHECK,
  prettier: changes("tidies how the code is laid out, without changing what it does"), "cargo fmt": changes("tidies how the code is laid out, without changing what it does"), gofmt: changes("tidies how the code is laid out, without changing what it does"),
  npx: outside("downloads a tool from the internet if it is not here yet, and runs it"), bunx: outside("downloads a tool from the internet if it is not here yet, and runs it"), uvx: outside("downloads a tool from the internet if it is not here yet, and runs it"),
  "apt install": SYSTEM_INSTALL, "apt-get install": SYSTEM_INSTALL, "brew install": SYSTEM_INSTALL, "choco install": SYSTEM_INSTALL, "winget install": SYSTEM_INSTALL, "dnf install": SYSTEM_INSTALL, "pacman -S": SYSTEM_INSTALL,

  curl: outside("fetches something from the internet"), wget: outside("downloads a file from the internet"), "invoke-webrequest": outside("fetches something from the internet"),
  ssh: outside("connects to another computer and can run commands there", NOT_UNDONE), scp: outside("copies files to or from another computer"), rsync: outside("copies files, possibly to or from another computer"),
  gh: outside("talks to GitHub with your account"), "gh pr": outside("works with pull requests on GitHub, which other people can see"), "gh release": outside("works with the project's public releases on GitHub"),
  "docker build": runs("builds a container, a boxed-up copy of the program and what it needs"), "docker run": runs("starts a program inside a container, a box kept apart from the rest of the computer"),
  "docker push": outside("uploads a container to the internet", NOT_UNDONE), "docker compose": runs("starts or stops a group of containers the project describes"),
};

/** Programs that run a file of the project's own code. */
const INTERPRETERS = new Set(["node", "bun", "deno", "python", "python3", "py", "ruby", "php", "java", "dotnet", "go", "cargo", "tsx", "ts-node"]);
/** Programs that run whatever text they are handed. */
const SHELLS = new Set(["sh", "bash", "zsh", "fish", "cmd", "powershell", "pwsh", "eval", "source", "xargs", "exec"]);
const SCRIPT_RUNNERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const NOWHERE = new Set(["/dev/null", "nul", "$null", "&1", "&2"]);

interface Part {
  words: string[];
  /** True when this part reads what the part before it printed. */
  piped: boolean;
  /** Files this part's output is written into. */
  into: string[];
}

/** Splits a command line into its parts, keeping quoted text whole. Also says whether a command hides inside it. */
export function commandParts(command: string): { parts: Part[]; nested: boolean } {
  const parts: Part[] = [];
  let part: Part = { words: [], piped: false, into: [] };
  let word = "";
  let has = false;
  let quote = "";
  let nested = false;
  let redirect = false;
  const endWord = () => {
    if (!has) return;
    if (redirect) part.into.push(word);
    else part.words.push(word);
    redirect = false;
    word = "";
    has = false;
  };
  const endPart = (piped: boolean) => {
    endWord();
    if (part.words.length || part.into.length) parts.push(part);
    part = { words: [], piped, into: [] };
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (quote) {
      if (c === quote) quote = "";
      else {
        if (quote === '"' && (c === "`" || (c === "$" && command[i + 1] === "("))) nested = true;
        word += c;
      }
    } else if (c === "'" || c === '"') {
      quote = c;
      has = true;
    } else if (c === "\\" && /[\s"'\\;|&<>$`]/.test(command[i + 1] ?? "")) {
      // Only in front of a character it can escape. Elsewhere it is part of a Windows path.
      word += command[++i];
      has = true;
    } else if (c === "`" || (c === "$" && command[i + 1] === "(")) {
      nested = true;
      word += c;
      has = true;
    } else if (c === " " || c === "\t") endWord();
    else if (c === "\n" || c === "\r" || c === ";") endPart(false);
    else if (c === "&" && command[i + 1] === "&") {
      endPart(false);
      i++;
    } else if (c === "|") {
      const or = command[i + 1] === "|";
      endPart(!or);
      if (or) i++;
    } else if (c === ">") {
      // "2>" and "&>" are still a redirect: the digit or the & belongs to it, not to a word.
      if (/^[0-9&]?$/.test(word)) word = "";
      has = word !== "";
      endWord();
      if (command[i + 1] === ">") i++;
      if (command[i + 1] === "&") {
        // ">&1" joins two outputs and writes no file.
        i++;
        while (/[0-9-]/.test(command[i + 1] ?? "")) i++;
      } else redirect = true;
    } else if (c === "&" && command[i + 1] !== ">") endPart(false);
    else {
      word += c;
      has = true;
    }
  }
  endPart(false);
  return { parts, nested };
}

const programOf = (word: string) => (word.split(/[\\/]/).pop() ?? word).toLowerCase().replace(/\.(exe|cmd|bat)$/, "");
const isFlag = (word: string) => word.startsWith("-");
const quoted = (text: string) => `"${text.length > 60 ? `${text.slice(0, 59)}…` : text}"`;

function explainPart(part: Part, cautions: Set<string>): { says: string; kind: Kind } {
  let words = part.words;
  // Settings put in front of a command, such as NODE_ENV=test, belong to it and are not the program.
  while (words.length > 1 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]!)) words = words.slice(1);
  let admin = false;
  while (words.length > 1 && ["sudo", "doas", "time", "nice", "nohup", "env", "command"].includes(programOf(words[0]!))) {
    if (["sudo", "doas"].includes(programOf(words[0]!))) admin = true;
    words = words.slice(1);
    while (words.length > 1 && (isFlag(words[0]!) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]!))) words = words.slice(1);
  }
  if (admin) cautions.add("It asks for administrator rights, so it can change anything on this computer, not only this project.");
  if (!words.length) return { says: "writes into a file", kind: "changes" };
  const program = programOf(words[0]!);
  const rest = words.slice(1);
  const sub = rest.find((w) => !isFlag(w));
  const flags = rest.filter(isFlag);
  const has = (...names: string[]) => flags.some((f) => names.includes(f) || (!f.startsWith("--") && names.some((n) => n.length === 2 && f.includes(n[1]!))));

  if (SHELLS.has(program)) {
    if (part.piped) cautions.add("It hands what came before straight to a program that runs it. If that came from the internet, nobody has read it first.");
    return { says: `runs other commands through ${quoted(program)}; Keyser cannot describe what those do`, kind: "unknown" };
  }
  if (SCRIPT_RUNNERS.has(program) && (sub === "run" || sub === "run-script")) {
    const script = rest.filter((w) => !isFlag(w))[1];
    if (script && /^test/.test(script)) return TESTS;
    if (script && /^(build|compile)/.test(script)) return BUILD;
    if (script && /^(lint|check|typecheck)/.test(script)) return { says: "runs the project's own check of the code", kind: "runs" };
    return { says: `runs the project's own task ${quoted(script ?? "?")}, which the project's files describe`, kind: "runs" };
  }
  if ((program === "python" || program === "python3" || program === "py") && rest[0] === "-m") {
    if (rest[1] === "pytest" || rest[1] === "unittest") return TESTS;
    if (rest[1] === "pip" && rest[2] === "install") {
      cautions.add(LIBRARIES);
      return INSTALL;
    }
  }
  const entry = (sub && KNOWN[`${program} ${sub.toLowerCase()}`]) || (rest[0] && KNOWN[`${program} ${rest[0]}`]) || undefined;
  const found = entry ?? KNOWN[program];
  if (!found) {
    if (INTERPRETERS.has(program) && sub) return { says: `runs a program from this project (${sub})`, kind: "runs" };
    return { says: `runs the program ${quoted(program)}; Keyser has no plain description for it`, kind: "unknown" };
  }
  if (found.caution) cautions.add(found.caution);
  let { says, kind } = found;
  // Where a flag turns a harmless command into another one, say so.
  if (found === DELETE && has("-r", "-R", "--recursive", "/s")) says = "deletes folders and everything inside them";
  if (program === "git" && sub === "push" && (has("-f", "--force") || flags.includes("--force-with-lease"))) cautions.add("It is forced: it can overwrite other people's work on the shared copy.");
  if (program === "git" && sub === "reset" && flags.includes("--hard")) cautions.add("Changes that were not saved in a commit are thrown away.");
  if (program === "git" && sub === "branch" && (has("-d", "-D") || flags.includes("--delete"))) ({ says, kind } = { says: "deletes a version (branch) of the project", kind: "changes" });
  if (program === "git" && sub === "branch" && !entryOnlyLists(rest)) kind = "changes";
  if (program === "find" && (flags.includes("-delete") || flags.includes("-exec") || flags.includes("-execdir"))) {
    if (flags.includes("-delete")) cautions.add(`It deletes the files it finds. ${UNDO_INSIDE}`);
    ({ says, kind } = { says: flags.includes("-delete") ? "looks for files by name and deletes them" : "looks for files by name and runs another command on each", kind: flags.includes("-delete") ? "changes" : "unknown" });
  }
  if (program === "sed" && flags.some((f) => /^(-i|--in-place)/.test(f))) ({ says, kind } = { says: "rewrites text inside files", kind: "changes" });
  if (program === "prettier" && !flags.includes("--write") && !flags.includes("-w")) ({ says, kind } = { says: "checks how the code is laid out", kind: "looks" });
  if ((program === "eslint" || program === "ruff") && flags.includes("--fix")) ({ says, kind } = { says: "checks the code for mistakes and fixes the simple ones itself", kind: "changes" });
  if ((program === "curl" || program === "wget") && (has("-d", "-F", "-T") || flags.some((f) => /^--(data|form|upload-file|post-data|post-file)/.test(f)) || rest.some((w, i) => (w === "-X" || w === "--request") && !/^(GET|HEAD)$/i.test(rest[i + 1] ?? "")))) {
    says = "sends data to a site on the internet";
    cautions.add(NOT_UNDONE);
  }
  if (program === "tar" && flags.some((f) => /^-?[a-z]*t/.test(f) && !/[xc]/.test(f))) kind = "looks";
  return { says, kind };
}

/** `git branch` with no name only lists. */
const entryOnlyLists = (rest: string[]) => rest.slice(1).every((w) => ["-a", "-r", "-v", "-vv", "--all", "--list", "--show-current"].includes(w));

/** What a command line does, part by part, with what to know before saying yes. */
export function explainCommand(command: string): Explained {
  const { parts, nested } = commandParts(command);
  const cautions = new Set<string>();
  const does: string[] = [];
  let onlyLooks = parts.length > 0 && !nested;
  const said = new Set<string>();
  for (const part of parts) {
    const { says, kind } = explainPart(part, cautions);
    if (kind !== "looks") onlyLooks = false;
    const into = part.into.filter((f) => !NOWHERE.has(f.toLowerCase()));
    if (into.length) onlyLooks = false;
    const line = says + (into.length ? `, and writes the result into the file ${into.join(", ")}` : "");
    // `cd` in front of the real command is noise for this reader.
    if (parts.length > 1 && programOf(part.words[0] ?? "") === "cd" && !into.length) continue;
    if (!said.has(line)) does.push(line);
    said.add(line);
  }
  if (nested) cautions.add("Another command is written inside this one, and Keyser does not describe that inner command.");
  // Anything worth a warning is not "only looking", whatever the program is.
  if (cautions.size) onlyLooks = false;
  if (!does.length) does.push("does nothing Keyser can describe");
  return { does, cautions: [...cautions], onlyLooks };
}

const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The lines shown under a question about a command or a tool, for a reader who does not write code. */
export function explainCall(name: string, input: Record<string, unknown>, diff: { sign: string }[] = []): string[] {
  if (name === "bash") {
    const e = explainCommand(String(input.command ?? ""));
    const out = e.does.length === 1 ? [`This ${e.does[0]}.`] : ["This does these things, in order:", ...e.does.map((d, i) => `  ${i + 1}. ${upper(d)}.`)];
    if (e.onlyLooks) out.push("It only looks. It changes nothing.");
    if (input.background === true) out.push("It keeps running in the background until it is stopped or the session ends.");
    return [...out, ...e.cautions.map((c) => `Careful: ${c}`)];
  }
  const path = String(input.path ?? "a file");
  const added = diff.filter((d) => d.sign === "+").length;
  const removed = diff.filter((d) => d.sign === "-").length;
  const count = (n: number) => `${n} line${n === 1 ? "" : "s"}`;
  if (name === "write") return [`This writes the file ${path}${added ? ` (${count(added)})` : ""}. If the file is already there, what is in it is replaced.`, "/undo takes it back."];
  if (name === "edit") return [`This changes part of the file ${path}${added || removed ? `: ${count(removed)} taken out, ${count(added)} put in` : ""}. The rest of the file stays as it is.`, "/undo takes it back."];
  if (name === "tool_call") return [`This uses a tool that is not part of Keyser (${String(input.name ?? "unnamed")}). It acts outside this folder, for example on a website or a service.`, `Careful: ${NOT_UNDONE}`];
  if (name === "workers") return ["This starts helpers that each work on their own copy of the project. What they finish is brought back into the project.", "/undo takes back what they brought in."];
  if (name === "remember") return ["This saves one short note in a file on this computer. Keyser reads its notes at the start of every later session.", "keyser memory shows the notes and removes them."];
  if (name === "job") return ["This looks at, or stops, a command that is running in the background."];
  return [`This uses the tool ${quoted(name)}. Keyser has no plain description for it.`];
}

/** What the model is told when the user asked for plain words. */
export const PLAIN_WORDS_NOTE = `The user does not write code. Everything you say to them must make sense to someone who has never programmed:
- Use everyday words. When a technical word cannot be avoided, say what it means in a few words the first time you use it.
- Before a group of steps, say in one sentence what you are about to do and why. Do not narrate every tool call.
- Do not show code, commands or file contents unless the user asks. Name a file by what it is for, with its name after it.
- End a task with three short parts, under these headings: "What I did", "How I know it works" (what was run and what it showed; if nothing was run, say so) and "What you may want to check".
- When you need a decision, give the choices in plain words and say what each one would mean for the user.
- Never claim more than was shown. "The tests pass" is not "it works": say which one you know.
This changes only how you talk to the user. Do the work with the same care, the same tests and the same tools.`;

/** What the model is told when the user switches back in the middle of a conversation. */
export const TECHNICAL_WORDS_NOTE = "The user switched plain words off. From here on, write for a programmer again: short, technical, with code and commands where they help.";
