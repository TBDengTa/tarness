import { execFile } from "node:child_process";

type WorkingSets = ReadonlyMap<number, number>;
const pending = new Map<string, Promise<WorkingSets>>();

function probeWorkingSets(pids: readonly number[]): Promise<WorkingSets> {
  const requested = new Set(pids);
  const filter = pids.map(pid => `IDProcess = ${pid}`).join(" OR ");
  // WorkingSetPrivate is resident, unshared physical memory in bytes, not commit.
  const probe = `
$ErrorActionPreference = 'Stop'
try {
  Get-CimInstance -ClassName Win32_PerfRawData_PerfProc_Process -Property IDProcess,WorkingSetPrivate -Filter '${filter}' | ForEach-Object {
    if ($null -ne $_.WorkingSetPrivate) {
      [Console]::WriteLine("$($_.IDProcess)|$($_.WorkingSetPrivate)")
    }
  }
} catch {}`;
  return new Promise<WorkingSets>(resolve => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", probe],
      { windowsHide: true, timeout: 3000, maxBuffer: 32 * 1024, encoding: "utf8" }, (error, stdout) => {
        if (error && !stdout) {
          resolve(new Map());
          return;
        }
        const values = new Map<number, number>();
        // A killed probe may still have reported some processes. Ignore its unfinished line.
        const lines = stdout.split(/\r?\n/u);
        lines.pop();
        for (const line of lines) {
          const match = /^(\d+)\|(\d+)$/u.exec(line);
          if (!match) continue;
          const pid = Number(match[1]);
          if (requested.has(pid)) values.set(pid, Number(match[2]) / 1024);
        }
        resolve(values);
      });
  });
}

/** Best-effort private resident working sets in KiB; unavailable PIDs are absent. */
export function windowsPrivateWorkingSets(pids: readonly number[]): Promise<ReadonlyMap<number, number>> {
  // Only OS PID numbers may enter the PowerShell/WQL expression.
  const requested = [...new Set(pids.filter(pid => Number.isInteger(pid) && pid > 0 && pid <= 0xffff_ffff))]
    .sort((a, b) => a - b);
  if (!requested.length) return Promise.resolve(new Map());
  const key = requested.join(",");
  let result = pending.get(key);
  if (!result) {
    result = probeWorkingSets(requested).finally(() => { pending.delete(key); });
    pending.set(key, result);
  }
  return result;
}

type TrimResult = { attempted: number; trimmed: number };
const trimPending = new Map<string, Promise<TrimResult>>();

function trimWorkingSets(pids: readonly number[]): Promise<TrimResult> {
  const filter = pids.join(",");
  // EmptyWorkingSet trims resident pages of the given processes, like PCL's
  // memory optimization does for the game process. Only validated integer PIDs
  // are interpolated; the C# helper never receives paths or command lines.
  const script = `
$ErrorActionPreference = 'Stop'
try {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class TarnessWorkingSet {
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern IntPtr OpenProcess(uint access, bool inheritHandle, int processId);
  [DllImport("psapi.dll", SetLastError = true)]
  public static extern bool EmptyWorkingSet(IntPtr process);
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool CloseHandle(IntPtr handle);
}
'@
  $total = 0
  $ok = 0
  foreach ($id in @(${filter})) {
    $total++
    $handle = [TarnessWorkingSet]::OpenProcess(0x0500, $false, $id)
    if ($handle -ne [IntPtr]::Zero) {
      try {
        if ([TarnessWorkingSet]::EmptyWorkingSet($handle)) { $ok++ }
      } finally { [void][TarnessWorkingSet]::CloseHandle($handle) }
    }
  }
  [Console]::WriteLine("$total|$ok")
} catch {}`;
  return new Promise<TrimResult>(resolve => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script],
      { windowsHide: true, timeout: 5000, maxBuffer: 16 * 1024, encoding: "utf8" }, (error, stdout) => {
        if (error && !stdout) {
          resolve({ attempted: pids.length, trimmed: 0 });
          return;
        }
        const line = stdout.trim().split(/\r?\n/u).at(-1) ?? "";
        const match = /^(\d+)\|(\d+)$/u.exec(line);
        if (!match) {
          resolve({ attempted: pids.length, trimmed: 0 });
          return;
        }
        resolve({ attempted: Number(match[1]), trimmed: Number(match[2]) });
      });
  });
}

/** Best-effort Windows working-set trim for validated integer PIDs. */
export function windowsTrimWorkingSets(pids: readonly number[]): Promise<TrimResult> {
  const requested = [...new Set(pids.filter(pid => Number.isInteger(pid) && pid > 0 && pid <= 0xffff_ffff))]
    .sort((a, b) => a - b);
  if (!requested.length) return Promise.resolve({ attempted: 0, trimmed: 0 });
  const key = requested.join(",");
  let result = trimPending.get(key);
  if (!result) {
    result = trimWorkingSets(requested).finally(() => { trimPending.delete(key); });
    trimPending.set(key, result);
  }
  return result;
}
