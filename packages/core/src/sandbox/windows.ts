// The command sandbox on Windows. A command is started with two limits, and neither needs administrator rights:
//  - a write-restricted token, so it can write only where a marker identity made for this purpose has been granted
//    access; and
//  - low integrity, so it can neither change nor delete anything that is not labelled low. The first limit alone
//    lets a delete through, because Windows does not count removing a file as writing to it.
// The working folder and a temp folder of its own get both the grant and the label. The command still reads what
// the user can read.
//
// Windows offers no way to close the network for such a token without them, so the network is not blocked: commands
// are only pointed at a proxy address that does not answer, which a program can ignore.
import { spawnSync } from "node:child_process";
import { createHash, randomInt } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The helper's source. It is compiled once with the C# compiler that ships with Windows, so no program is downloaded. */
export const HELPER_SOURCE = String.raw`
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;

static class Program {
  [StructLayout(LayoutKind.Sequential)] struct SID_AND_ATTRIBUTES { public IntPtr Sid; public uint Attributes; }
  [StructLayout(LayoutKind.Sequential)] struct PROCESS_INFORMATION { public IntPtr hProcess; public IntPtr hThread; public uint pid; public uint tid; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct STARTUPINFO {
    public int cb; public string reserved; public string desktop; public string title;
    public uint x, y, xSize, ySize, xChars, yChars, fill, flags; public ushort show, reserved2; public IntPtr reserved3;
    public IntPtr stdIn, stdOut, stdErr;
  }
  [DllImport("kernel32")] static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32")] static extern IntPtr GetStdHandle(int which);
  [DllImport("kernel32", SetLastError = true)] static extern uint WaitForSingleObject(IntPtr handle, uint ms);
  [DllImport("kernel32", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr process, out uint code);
  [DllImport("advapi32", SetLastError = true)] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
  [DllImport("advapi32", SetLastError = true)] static extern bool GetTokenInformation(IntPtr token, int kind, IntPtr info, int length, out int needed);
  [DllImport("advapi32", SetLastError = true)] static extern bool SetTokenInformation(IntPtr token, int kind, IntPtr info, int length);
  [DllImport("advapi32", SetLastError = true)] static extern bool CreateRestrictedToken(IntPtr token, uint flags, uint disableCount, IntPtr disable, uint deleteCount, IntPtr delete, uint restrictCount, [In] SID_AND_ATTRIBUTES[] restrict, out IntPtr created);
  [DllImport("advapi32", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool ConvertStringSecurityDescriptorToSecurityDescriptorW(string text, uint revision, out IntPtr descriptor, IntPtr size);
  [DllImport("advapi32", SetLastError = true)] static extern bool GetSecurityDescriptorSacl(IntPtr descriptor, out bool present, out IntPtr sacl, out bool defaulted);
  [DllImport("advapi32", CharSet = CharSet.Unicode)] static extern uint SetNamedSecurityInfoW(string name, int type, uint what, IntPtr owner, IntPtr group, IntPtr dacl, IntPtr sacl);
  [DllImport("advapi32", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool CreateProcessAsUserW(IntPtr token, string app, StringBuilder commandLine, IntPtr processAttributes, IntPtr threadAttributes, bool inherit, uint flags, IntPtr environment, string directory, ref STARTUPINFO startup, out PROCESS_INFORMATION made);

  const uint WRITE_RESTRICTED = 0x8;
  const int TokenDefaultDacl = 6, TokenIntegrityLevel = 25, TokenLogonSid = 28;

  // Labels a folder, and through inheritance what is and will be in it, as low integrity: a low process may change it.
  static void LabelLow(string folder) {
    IntPtr descriptor, sacl;
    bool present, defaulted;
    if (!ConvertStringSecurityDescriptorToSecurityDescriptorW("S:(ML;OICI;NW;;;LW)", 1, out descriptor, IntPtr.Zero)) throw Failed("ConvertStringSecurityDescriptorToSecurityDescriptor");
    if (!GetSecurityDescriptorSacl(descriptor, out present, out sacl, out defaulted)) throw Failed("GetSecurityDescriptorSacl");
    uint error = SetNamedSecurityInfoW(folder, 1, 0x10, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, sacl);
    if (error != 0) throw new Exception("Labelling " + folder + " failed with Windows error " + error);
  }

  static IntPtr Native(SecurityIdentifier sid) {
    var bytes = new byte[sid.BinaryLength];
    sid.GetBinaryForm(bytes, 0);
    var memory = Marshal.AllocHGlobal(bytes.Length);
    Marshal.Copy(bytes, 0, memory, bytes.Length);
    return memory;
  }

  static Exception Failed(string what) { return new Exception(what + " failed with Windows error " + Marshal.GetLastWin32Error()); }

  // The usual rules for one argument on a Windows command line.
  static string Quote(string arg) {
    if (arg.Length > 0 && arg.IndexOfAny(new[] { ' ', '\t', '\n', '\v', '"' }) < 0) return arg;
    var quoted = new StringBuilder("\"");
    int slashes = 0;
    foreach (char c in arg) {
      if (c == '\\') { slashes++; continue; }
      if (c == '"') { quoted.Append('\\', slashes * 2 + 1); quoted.Append('"'); }
      else { quoted.Append('\\', slashes); quoted.Append(c); }
      slashes = 0;
    }
    quoted.Append('\\', slashes * 2);
    quoted.Append('"');
    return quoted.ToString();
  }

  // Gives the marker identity the right to change a folder and what is in it. Does nothing where it already has it.
  static int Grant(SecurityIdentifier marker, IEnumerable<string> folders) {
    foreach (var folder in folders) {
      var info = new DirectoryInfo(folder);
      var security = info.GetAccessControl(AccessControlSections.Access);
      bool has = false;
      foreach (FileSystemAccessRule rule in security.GetAccessRules(true, false, typeof(SecurityIdentifier)))
        if (rule.IdentityReference.Equals(marker) && rule.AccessControlType == AccessControlType.Allow && (rule.FileSystemRights & FileSystemRights.Modify) == FileSystemRights.Modify) has = true;
      if (has) continue;
      LabelLow(folder);
      security.AddAccessRule(new FileSystemAccessRule(marker, FileSystemRights.Modify | FileSystemRights.DeleteSubdirectoriesAndFiles, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
      info.SetAccessControl(security);
    }
    return 0;
  }

  static int Run(SecurityIdentifier marker, string[] command) {
    IntPtr mine;
    if (!OpenProcessToken(GetCurrentProcess(), 0xF01FF, out mine)) throw Failed("OpenProcessToken");

    // A write succeeds only where one of these also has access: everyone, this logon, or the marker.
    var allowed = new List<SecurityIdentifier> { new SecurityIdentifier(WellKnownSidType.WorldSid, null), marker };
    int needed;
    GetTokenInformation(mine, TokenLogonSid, IntPtr.Zero, 0, out needed);
    if (needed > 0) {
      var buffer = Marshal.AllocHGlobal(needed);
      if (GetTokenInformation(mine, TokenLogonSid, buffer, needed, out needed) && Marshal.ReadInt32(buffer) > 0)
        allowed.Add(new SecurityIdentifier(Marshal.ReadIntPtr(buffer, IntPtr.Size)));
    }
    var restrict = new SID_AND_ATTRIBUTES[allowed.Count];
    for (int i = 0; i < allowed.Count; i++) restrict[i].Sid = Native(allowed[i]);
    IntPtr token;
    if (!CreateRestrictedToken(mine, WRITE_RESTRICTED, 0, IntPtr.Zero, 0, IntPtr.Zero, (uint)restrict.Length, restrict, out token)) throw Failed("CreateRestrictedToken");

    // What the command creates for itself, such as pipes between its own programs, must stay usable by it.
    var acl = new RawAcl(GenericAcl.AclRevision, allowed.Count + 2);
    var owners = new List<SecurityIdentifier>(allowed);
    owners.RemoveAt(0);
    owners.Add(WindowsIdentity.GetCurrent().User);
    owners.Add(new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null));
    foreach (var sid in owners) acl.InsertAce(acl.Count, new CommonAce(AceFlags.None, AceQualifier.AccessAllowed, 0x10000000, sid, false, null));
    var aclBytes = new byte[acl.BinaryLength];
    acl.GetBinaryForm(aclBytes, 0);
    var aclMemory = Marshal.AllocHGlobal(aclBytes.Length);
    Marshal.Copy(aclBytes, 0, aclMemory, aclBytes.Length);
    var holder = Marshal.AllocHGlobal(IntPtr.Size);
    Marshal.WriteIntPtr(holder, aclMemory);
    if (!SetTokenInformation(token, TokenDefaultDacl, holder, IntPtr.Size)) throw Failed("SetTokenInformation");

    // Low integrity: nothing outside the labelled folders can be changed or deleted, whatever its permissions say.
    var level = new SID_AND_ATTRIBUTES[1];
    level[0].Sid = Native(new SecurityIdentifier("S-1-16-4096"));
    level[0].Attributes = 0x20;
    var levelMemory = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(SID_AND_ATTRIBUTES)));
    Marshal.StructureToPtr(level[0], levelMemory, false);
    if (!SetTokenInformation(token, TokenIntegrityLevel, levelMemory, Marshal.SizeOf(typeof(SID_AND_ATTRIBUTES)) + 12)) throw Failed("SetTokenInformation for the integrity level");

    var line = new StringBuilder();
    foreach (var part in command) { if (line.Length > 0) line.Append(' '); line.Append(Quote(part)); }
    var startup = new STARTUPINFO();
    startup.cb = Marshal.SizeOf(typeof(STARTUPINFO));
    startup.flags = 0x100;
    startup.stdIn = GetStdHandle(-10);
    startup.stdOut = GetStdHandle(-11);
    startup.stdErr = GetStdHandle(-12);
    PROCESS_INFORMATION made;
    if (!CreateProcessAsUserW(token, null, line, IntPtr.Zero, IntPtr.Zero, true, 0, IntPtr.Zero, null, ref startup, out made)) throw Failed("CreateProcessAsUser");
    WaitForSingleObject(made.hProcess, 0xFFFFFFFF);
    uint code;
    if (!GetExitCodeProcess(made.hProcess, out code)) throw Failed("GetExitCodeProcess");
    return unchecked((int)code);
  }

  // keyser-sandbox grant <marker> <folder>...
  // keyser-sandbox run <marker> [--temp <folder>] [--no-net] -- <program> <argument>...
  static int Main(string[] args) {
    try {
      var marker = new SecurityIdentifier(args[1]);
      var rest = new List<string>(args);
      rest.RemoveRange(0, 2);
      if (args[0] == "grant") return Grant(marker, rest);
      int at = rest.IndexOf("--");
      for (int i = 0; i < at; i++) {
        if (rest[i] == "--temp") { Environment.SetEnvironmentVariable("TEMP", rest[i + 1]); Environment.SetEnvironmentVariable("TMP", rest[i + 1]); }
        if (rest[i] == "--no-net") foreach (var name in new[] { "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy" }) Environment.SetEnvironmentVariable(name, "http://127.0.0.1:9");
      }
      rest.RemoveRange(0, at + 1);
      return Run(marker, rest.ToArray());
    } catch (Exception e) {
      Console.Error.WriteLine("keyser-sandbox: " + e.Message);
      return 125;
    }
  }
}
`;

export interface WindowsSandbox {
  /** The compiled helper. */
  helper: string;
  /** The marker identity whose access decides where commands may write. */
  marker: string;
  /** The temp folder commands are given, since the user's own is not open to them. */
  temp: string;
}

type Env = Record<string, string | undefined>;

function compiler(env: Env): string | undefined {
  const root = env.SystemRoot ?? env.windir ?? "C:\\Windows";
  return ["Framework64", "Framework"].map((bits) => join(root, "Microsoft.NET", bits, "v4.0.30319", "csc.exe")).find((path) => existsSync(path));
}

const ran = (program: string, args: string[]) => spawnSync(program, args, { encoding: "utf8", timeout: 60_000, windowsHide: true });

/**
 * Builds the helper if this version of it is not there yet, and makes the marker identity. Returns undefined, with
 * the reason in `why`, where that cannot be done; the caller then runs commands without a sandbox and says so.
 */
export function prepareWindowsSandbox(dir: string, env: Env = process.env, why: { reason?: string } = {}): WindowsSandbox | undefined {
  try {
    mkdirSync(dir, { recursive: true });
    const helper = join(dir, `keyser-sandbox-${createHash("sha256").update(HELPER_SOURCE).digest("hex").slice(0, 12)}.exe`);
    if (!existsSync(helper)) {
      const csc = compiler(env);
      if (!csc) {
        why.reason = "the C# compiler that ships with Windows was not found";
        return undefined;
      }
      // The source and the output carry this process's number, so two sessions starting together share no file,
      // and the result is moved into place whole.
      const source = join(dir, `keyser-sandbox.${process.pid}.cs`);
      const building = `${helper}.${process.pid}.tmp.exe`;
      let said = "";
      // The compiler now and then fails on a busy machine with nothing to say for itself, so it gets a second go.
      for (let attempt = 0; attempt < 2 && !existsSync(building); attempt++) {
        writeFileSync(source, HELPER_SOURCE);
        const built = ran(csc, ["/nologo", "/optimize", "/target:exe", `/out:${building}`, source]);
        const text = (built.stdout || built.stderr || String(built.error?.message ?? "")).trim().split("\n")[0] ?? "";
        // With no message, say what is known: how the compiler ended, and whether it left a file.
        said = text || (built.status === 0 ? "the compiler reported success but left no file (security software may have removed it)" : built.signal ? `the compiler was stopped (${built.signal})` : `the compiler ended with code ${built.status} and no message`);
      }
      rmSync(source, { force: true });
      if (!existsSync(building)) {
        why.reason = `the sandbox helper could not be built: ${said}`;
        return undefined;
      }
      if (!existsSync(helper)) renameSync(building, helper);
      else rmSync(building, { force: true });
    }
    const markerFile = join(dir, "marker");
    // An identity that belongs to no account: only an entry that names it gives it access.
    if (!existsSync(markerFile)) writeFileSync(markerFile, `S-1-5-21-${randomInt(1, 2 ** 31)}-${randomInt(1, 2 ** 31)}-${randomInt(1, 2 ** 31)}-${randomInt(100000, 999999)}`, { flag: "wx" });
    const temp = join(dir, "temp");
    mkdirSync(temp, { recursive: true });
    return { helper, marker: readFileSync(markerFile, "utf8").trim(), temp };
  } catch (e) {
    why.reason = e instanceof Error ? e.message : String(e);
    return undefined;
  }
}

/** Lets sandboxed commands write in these folders. Returns nothing when every one was opened, and otherwise what went wrong. */
export function grantWindows(box: WindowsSandbox, folders: string[]): string | undefined {
  const done = ran(box.helper, ["grant", box.marker, ...folders]);
  return done.status === 0 ? undefined : (done.stderr || String(done.error ?? `exit code ${done.status}`)).trim().split("\n")[0];
}

/** The argv that runs a program under the write-restricted token. */
export function windowsArgv(box: WindowsSandbox, argv: string[], allowNet: boolean): string[] {
  return [box.helper, "run", box.marker, "--temp", box.temp, ...(allowNet ? [] : ["--no-net"]), "--", ...argv];
}
