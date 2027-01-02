// What the window may ask the main process for, and what it is told. The preload script exposes exactly this.
import type { AccountEvent, AccountMethods, ChatEvent, ChatMethods, CommandState } from "@protocol/messages.ts";
import type { PhoneAction, PhoneState } from "@protocol/phone.ts";

export type Theme = "system" | "dark" | "light";

/** What closing a window does while the agent is working in it: ask each time, keep working, or stop the work. */
export type OnClose = "ask" | "keep" | "stop";

/** A piece of work, by the folder and the saved conversation it belongs to. */
export interface Unfinished {
  root: string;
  session: string;
  title: string;
}

/** What the small window shows: the chat that most needs a look, and where its work is. */
export interface MiniState {
  /** The program behind the chat, so the main window can be brought to it. */
  chat: string;
  title: string;
  project: string;
  phase: "working" | "asking" | "done" | "idle";
  headline: string;
  subject: string;
  /** The kind of step under way, which gives the window its colour. */
  kind: string;
  /** When the work began, for the clock. */
  since: number | null;
  /** The question that waits, when one does. A yes or no to a command or a site can be given from the small window. */
  ask?: { id: number; title: string; body: string; quick: boolean };
  /** For work that is done: until when that is still news. After it the window shows nothing is running, or goes. */
  until?: number;
  steps: number;
  /** The last lines of the change being written, or of what a command printed. */
  lines: { sign: "+" | "-" | " " | "$"; text: string }[];
  dark: boolean;
  accent: string;
  motion: string;
  /** Opened by hand, so it stays whether or not the main window is in front. */
  /** The chat in front in the main window: where words typed in the small window go when nothing is running. */
  front?: { chat: string; title: string };
  /** How many other chats of the window are working or asking. */
  others?: number;
  /** For work that is over: how many files it changed, and by how many lines. */
  changed?: { files: number; added: number; removed: number };
  /** For work that is over: a check that could fail showed that it is right. */
  proved?: boolean;
  /** Whether another chat is as pressing as this one, so that the small window can be turned to it. */
  next?: boolean;
  pinned: boolean;
  /** Comes up by itself while the main window is out of sight. */
  away: boolean;
}

export interface ProjectInfo {
  /** The folder's full path. */
  root: string;
  name: string;
}

export interface Boot {
  platform: NodeJS.Platform;
  version: string;
  theme: Theme;
  dark: boolean;
  project: ProjectInfo | null;
  recent: ProjectInfo[];
  onClose: OnClose;
  /** False when this computer draws the window without a graphics card, where every moving thing costs processor time. */
  accelerated: boolean;
  /** Work that was going on when the app last stopped without warning, such as when the computer was shut down. */
  cutOff: Unfinished[];
}

export interface Entry {
  name: string;
  /** Relative to the project, always with forward slashes. */
  path: string;
  folder: boolean;
}

/** Most things of one folder that the tree shows. A list that is one longer says that there are more. */
export const LISTED = 2000;

export type FileContent =
  | { kind: "text"; text: string; stamp: number }
  | { kind: "picture"; url: string }
  | { kind: "other"; why: string };

export type GitMark = "M" | "A" | "D";

export interface GitFile {
  path: string;
  mark: GitMark;
  added: number;
  removed: number;
}

export interface GitState {
  /** False when the folder is not in a git repository, or git is not installed. */
  repo: boolean;
  branch: string;
  files: GitFile[];
}

export interface DiffRow {
  sign: "+" | "-" | " ";
  /** Line number in the new file, or in the old one for a removed line. */
  line: number;
  text: string;
}

/** Runs of lines that belong together. */
export type Diff = DiffRow[][];

export interface Methods {
  boot: { params: undefined; result: Boot };
  setTheme: { params: { theme: Theme }; result: null };
  /** Shows the system's folder picker. Null when the person closed it. */
  pickFolder: { params: undefined; result: ProjectInfo | null };
  openFolder: { params: { root: string }; result: ProjectInfo };
  newWindow: { params: undefined; result: null };
  /** Called once by a page for the project it shows: what was open in it, and the chats that are running in it already. */
  layout: { params: undefined; result: { saved: unknown; running: { session: string; title: string }[] } };
  /** Keeps what is open in the project. Called whenever it changes. */
  saveLayout: { params: { root: string; layout: unknown }; result: null };
  forgetFolder: { params: { root: string }; result: ProjectInfo[] };
  openLink: { params: { url: string }; result: null };
  /** Shows a file of the project in the system's file manager. */
  reveal: { params: { path: string }; result: null };
  /** Files with changes that are not saved, so closing the window can ask first. */
  unsaved: { params: { count: number }; result: null };

  account: { params: { method: keyof AccountMethods; params?: unknown }; result: unknown };

  /** The `keyser` command for terminals. The app remembers a removal, so it does not put the command back by itself. */
  command: { params: { do: "status" | "install" | "remove" }; result: CommandState };
  /** Brings the app to this version. Returns what to tell the person, or nothing when the app is about to restart. */
  installUpdate: { params: { version: string; /** "idle" waits until no chat is working any more. */ when?: "now" | "idle" }; result: string };
  setOnClose: { params: { onClose: OnClose }; result: null };
  /** The person carried on with cut-off work, or let it go, so it is not offered again. */
  settleCutOff: { params: { session: string }; result: null };

  /** Phones as a second screen: turn them on or off, make the code a new phone scans, let one in, remove one. */
  phone: { params: PhoneAction; result: PhoneState };

  /** What the small window should show now. The main process decides whether it is on screen. */
  mini: { params: { state: MiniState }; result: null };
  /** From the small window itself: bring the main window to the chat, or put the small one away. */
  miniFront: { params: undefined; result: null };
  miniClose: { params: undefined; result: null };
  /** From the small window: show the next chat that is as pressing as the one on show. */
  miniNext: { params: undefined; result: null };
  /** From the small window: the person's yes or no to the question it shows. */
  miniAnswer: { params: { /** The chat, the question and its words as the small window showed them. */ chat: string; id: number; body: string; yes: boolean }; result: null };
  /** Words typed in the small window while nothing is running, for the chat in front. */
  miniSay: { params: { /** The chat the small window named under its box. */ chat: string; text: string }; result: null };

  chatOpen: { params: { session?: string }; result: string };
  chatCall: { params: { chat: string; method: keyof ChatMethods; params?: unknown }; result: unknown };
  chatClose: { params: { chat: string }; result: null };
  /** Says which web page in the Browser panel is the one this chat's agent works in, by the id of its contents. */
  pageReady: { params: { chat: string; contents: number }; result: null };

  /** What is in a folder, never more than one over LISTED. */
  list: { params: { folder: string }; result: Entry[] };
  /** Every file worth offering by name: what git knows about, or a walk that skips the usual build folders. */
  allFiles: { params: undefined; result: string[] };
  read: { params: { path: string }; result: FileContent };
  /** Saves a file. Fails when it changed on disk after `stamp`, unless `stamp` is left out. */
  write: { params: { path: string; text: string; stamp?: number }; result: number };
  create: { params: { path: string; folder: boolean }; result: null };
  rename: { params: { from: string; to: string }; result: null };
  /** Moves a file or folder to the system's bin. */
  trash: { params: { path: string }; result: null };
  /** The folders to watch from now on. Changes arrive as `disk` events. */
  watch: { params: { folders: string[] }; result: null };

  gitState: { params: undefined; result: GitState };
  gitDiff: { params: { path: string }; result: Diff };
  /** The file as it was at the last commit, or null when it is new. */
  gitBefore: { params: { path: string }; result: string | null };

  terminalOpen: { params: { cols: number; rows: number }; result: { id: string; shell: string; windowsBuild?: number } };
  terminalWrite: { params: { id: string; data: string }; result: null };
  terminalSize: { params: { id: string; cols: number; rows: number }; result: null };
  /** So much of what a terminal printed has been drawn. A program that prints faster than that is made to wait. */
  terminalSeen: { params: { id: string; letters: number }; result: null };
  terminalClose: { params: { id: string }; result: null };
}

export interface Events {
  chat: { chat: string; event: ChatEvent };
  /** The account side wants the browser opened, or has something to report. */
  account: { event: AccountEvent };
  /** Something changed inside these watched folders. */
  disk: { folders: string[] };
  terminal: { id: string; data: string };
  terminalEnd: { id: string; code: number };
  dark: { dark: boolean };
  /** Whether the window can be seen at all. Out of sight, the page holds its movement still. */
  sight: { seen: boolean };
  /** For the small window: what to show. */
  mini: { state: MiniState };
  /** The small window was put away by the person. */
  miniClosed: Record<string, never>;
  /** The person asked the small window for the next chat at work. */
  miniNext: Record<string, never>;
  /** A yes or no given in the small window, for the page that has the chat to pass on. */
  miniAnswer: { chat: string; id: number; body: string; yes: boolean };
  /** Words typed in the small window, for the page to send in the chat in front. */
  miniSay: { chat: string; text: string };
  /** The person asked to see this conversation, from a notification or the icon by the clock. */
  show: { chat: string };
  /** Something about phones changed: one asks to be let in, connected or left. */
  phone: { state: PhoneState };
  /** A chat's agent wants its page in the Browser panel put up or brought forward, or has lost the page it had. */
  agentPage: { chat: string; show: boolean };
  /** A page in the browser pane asked for a new window. */
  popup: { url: string };
}

export interface Bridge {
  call: <K extends keyof Methods>(method: K, ...params: Methods[K]["params"] extends undefined ? [] : [Methods[K]["params"]]) => Promise<Methods[K]["result"]>;
  on: <K extends keyof Events>(event: K, use: (value: Events[K]) => void) => () => void;
}
