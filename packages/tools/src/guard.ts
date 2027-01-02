// Ends what keyser started when keyser itself is ended in a way it can do nothing about: killed outright, or taken
// by the system for want of memory. A small shell waits at the other end of a pipe. The pipe closes when keyser is
// gone, however it went, and the shell then ends every program it was told of. Windows has no process groups to
// name; closing the console there takes its programs along.
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";

const SCRIPT = `trap '' HUP INT TERM
all=' '
soft=' '
while read -r what group; do
  case $what in
    +) all="$all$group " ;;
    '~') soft="$soft$group " ;;
    -)
      case $all in *" $group "*) all="\${all%% $group *} \${all#* $group }" ;; esac
      case $soft in *" $group "*) soft="\${soft%% $group *} \${soft#* $group }" ;; esac ;;
  esac
done
for group in $all; do kill -9 "-$group" 2>/dev/null; done
[ "$soft" = ' ' ] && exit
for group in $soft; do kill -TERM "-$group" 2>/dev/null; done
sleep 2
for group in $soft; do kill -9 "-$group" 2>/dev/null; done`;

/** The programs this one has started that are still running. */
function children(then: (pids: number[]) => void): void {
  const numbers = (text: string) => then(text.split(/\s+/).filter(Boolean).map(Number));
  if (process.platform !== "linux") return void execFile("pgrep", ["-P", String(process.pid)], (_e, out) => numbers(String(out)));
  try {
    numbers(readdirSync("/proc/self/task").map((thread) => readFileSync(`/proc/self/task/${thread}/children`, "utf8")).join(" "));
  } catch {
    // A thread ended while it was being looked at, or this kernel keeps no such list. The next look may see it.
  }
}

/** Commands run in a group of their own, named by the number of its first program. */
function leadsGroup(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

export class Guard {
  private shell: ChildProcess | undefined;
  private watched = new Set<number>();
  private commands = 0;
  private stopLooking: (() => void) | undefined;

  constructor(private firstLookMs = 300) {}

  /** From here on the process group that `pid` leads does not outlive this program. `gently` gives it a moment to end by itself first. */
  add(pid: number, gently = false): void {
    if (process.platform === "win32" || this.watched.has(pid)) return;
    this.watched.add(pid);
    if (!this.shell) {
      // In a group of its own, or the signal that ends keyser would end the guard with it.
      this.shell = spawn("sh", ["-c", SCRIPT], { cwd: "/", detached: true, stdio: ["pipe", "ignore", "ignore"] });
      // Without a guard the work goes on as it would anyway.
      this.shell.on("error", () => {});
      this.shell.stdin?.on("error", () => {});
      this.shell.unref();
    }
    this.shell.stdin?.write(`${gently ? "~" : "+"} ${pid}\n`);
  }

  /** It ended by itself. Its number may belong to another program later. */
  drop(pid: number): void {
    if (this.watched.delete(pid)) this.shell?.stdin?.write(`- ${pid}\n`);
  }

  /**
   * A command is about to run, and the engine does not say which program it became. Programs that lead a group and were
   * not there before are it. Most commands are over before the first look.
   */
  commandBegan(): void {
    if (process.platform === "win32" || this.commands++) return;
    const before = new Set<number>([...this.watched]);
    const found: number[] = [];
    let wait = this.firstLookMs;
    let over = false;
    let timer: ReturnType<typeof setTimeout>;
    const look = () => {
      timer = setTimeout(() => children((pids) => {
        if (over) return;
        for (const pid of pids) {
          if (before.has(pid) || this.watched.has(pid) || pid === this.shell?.pid || !leadsGroup(pid)) continue;
          this.add(pid);
          found.push(pid);
        }
        wait = Math.min(5000, wait * 2);
        look();
      }), wait);
      timer.unref();
    };
    children((pids) => {
      for (const pid of pids) before.add(pid);
      if (!over) look();
    });
    this.stopLooking = () => {
      over = true;
      clearTimeout(timer);
      for (const pid of found) this.drop(pid);
    };
  }

  commandEnded(): void {
    if (process.platform === "win32" || !this.commands || --this.commands) return;
    this.stopLooking?.();
    this.stopLooking = undefined;
  }
}
