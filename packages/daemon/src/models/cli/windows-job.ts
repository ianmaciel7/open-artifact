/** A short-lived supervisor, itself in a non-breakaway Job before starting any command.
 * Its sole Job handle is not inherited. Exiting (including forced termination) closes it,
 * so descendants cannot survive a successful command, cancellation, or daemon exit.
 * Compile once per daemon using Windows' .NET Framework compiler; never fall back uncontained.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let executable: string | undefined;

const source = String.raw`
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
class CliJob {
  [StructLayout(LayoutKind.Sequential)] struct Basic {
    public long PerProcessUserTimeLimit, PerJobUserTimeLimit;
    public uint LimitFlags;
    public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
    public uint ActiveProcessLimit;
    public UIntPtr Affinity;
    public uint PriorityClass, SchedulingClass;
  }
  [StructLayout(LayoutKind.Sequential)] struct Io {
    public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount;
    public ulong ReadTransferCount, WriteTransferCount, OtherTransferCount;
  }
  [StructLayout(LayoutKind.Sequential)] struct Limits {
    public Basic BasicLimitInformation;
    public Io IoInfo;
    public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
  }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern IntPtr CreateJobObject(IntPtr security, string name);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool SetInformationJobObject(IntPtr job, int kind, ref Limits limits, uint size);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct Startup {
    public int cb;
    public string reserved, desktop, title;
    public uint x, y, width, height, charsX, charsY, fill, flags;
    public ushort show, reservedSize;
    public IntPtr reservedData, stdin, stdout, stderr;
  }
  [StructLayout(LayoutKind.Sequential)] struct Child {
    public IntPtr process, thread;
    public uint pid, tid;
  }
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int kind);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern bool CreateProcess(string app, StringBuilder command, IntPtr ps, IntPtr ts,
    bool inherit, uint flags, IntPtr env, string cwd, ref Startup startup, out Child child);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint timeout);
  [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr handle, out uint code);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  // Hold the only Job handle until process exit. Do not CloseHandle while this process is in it.
  static IntPtr job;
  static string Quote(string arg) {
    var result = new StringBuilder("\"");
    int slashes = 0;
    foreach (char c in arg) {
      if (c == '\\') { slashes++; continue; }
      if (c == '"') result.Append('\\', slashes * 2 + 1);
      else result.Append('\\', slashes);
      result.Append(c); slashes = 0;
    }
    return result.Append('\\', slashes * 2).Append('"').ToString();
  }
  static int Main(string[] args) {
    try {
      // Open the daemon's process handle before launching a command; never kill a PID later.
      var parent = Process.GetProcessById(int.Parse(args[0]));
      var parentHandle = parent.Handle;
      if (parent.HasExited) return 125;
      job = CreateJobObject(IntPtr.Zero, null);
      if (job == IntPtr.Zero) throw new Win32Exception();
      var limits = new Limits();
      limits.BasicLimitInformation.LimitFlags = 0x2000; // KILL_ON_JOB_CLOSE; no breakaway
      if (!SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(limits))) throw new Win32Exception();
      if (!AssignProcessToJobObject(job, GetCurrentProcess())) throw new Win32Exception();
      // No child exists before this process belongs to the Job: inheritance is atomic at creation.
      var watchdog = new Thread(() => { parent.WaitForExit(); Environment.Exit(125); });
      watchdog.IsBackground = true;
      watchdog.Start();
      var commandArgs = new StringBuilder();
      for (int i = 1; i < args.Length; i++) {
        if (i > 1) commandArgs.Append(' ');
        commandArgs.Append(Quote(args[i]));
      }
      var start = new Startup();
      start.cb = Marshal.SizeOf(start);
      start.flags = 0x100; // STARTF_USESTDHANDLES: preserve Node's exact binary pipes
      start.stdin = GetStdHandle(-10); start.stdout = GetStdHandle(-11); start.stderr = GetStdHandle(-12);
      Child child;
      if (!CreateProcess(null, commandArgs, IntPtr.Zero, IntPtr.Zero, true, 0x08000000,
          IntPtr.Zero, null, ref start, out child)) throw new Win32Exception();
      CloseHandle(child.thread);
      if (WaitForSingleObject(child.process, 0xffffffff) != 0) throw new Win32Exception();
      uint code;
      if (!GetExitCodeProcess(child.process, out code)) throw new Win32Exception();
      CloseHandle(child.process);
      return unchecked((int)code);
    } catch (Exception error) {
      Console.Error.WriteLine("Open Artifacts CLI Job: " + error.Message);
      return 125;
    }
  }
}
`;

export function windowsJobCommand(command: string, args: string[]): { command: string; args: string[] } {
  if (!executable) {
    const dir = mkdtempSync(join(tmpdir(), 'oa-cli-job-'));
    const file = join(dir, 'supervisor.cs');
    const output = join(dir, 'supervisor.exe');
    try {
      writeFileSync(file, source);
      const root = process.env.SystemRoot ?? 'C:\\Windows';
      execFileSync(join(root, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
        ['/nologo', '/target:exe', '/optimize+', `/out:${output}`, file], { windowsHide: true, timeout: 30_000 });
      executable = output;
      process.once('exit', () => {
        try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* Windows may still hold an image lock. */ }
      });
    } catch (error) {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      throw error;
    }
  }
  return { command: executable, args: [String(process.pid), command, ...args] };
}
