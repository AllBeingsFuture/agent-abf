import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { delimiter, join, resolve } from 'node:path'

// Windows has no shebang support. Compile a tiny native entry point once per
// test worker, using Windows PowerShell and the shell shipped with Git. Keep
// argv, stdin, cwd and exit codes intact, including paths with spaces.
let launcher
function compile(target) {
  const git = execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim()
  const sh = resolve(git, '../../../bin/sh.exe')
  const tools = resolve(git, '../../../usr/bin')
  if (!existsSync(sh)) throw Error('CLI fixtures require Git for Windows: ' + sh)
  const source = `
using System;
using System.IO;
using System.Diagnostics;
using System.Reflection;
public class Fixture {
  public static int Main() {
    string script = Path.ChangeExtension(Assembly.GetExecutingAssembly().Location, null);
    string cmd = Environment.CommandLine;
    int end = cmd.StartsWith("\\\"") ? cmd.IndexOf('"', 1) + 1 : cmd.IndexOf(' ');
    string args = end < 0 ? "" : cmd.Substring(end);
    bool shell = File.ReadAllText(script).StartsWith("#!/bin/sh");
    var start = new ProcessStartInfo(shell ? ${JSON.stringify(sh)} : ${JSON.stringify(process.execPath)}, "\\\"" + script + "\\\"" + args);
    start.UseShellExecute = false;
    if (shell) start.EnvironmentVariables["PATH"] = ${JSON.stringify(tools + ';')} + start.EnvironmentVariables["PATH"];
    using (var child = Process.Start(start)) { child.WaitForExit(); return child.ExitCode; }
  }
}`
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    'Add-Type -TypeDefinition $env:FIXTURE_CS -OutputAssembly $env:FIXTURE_EXE -OutputType ConsoleApplication -ErrorAction Stop'],
    { windowsHide: true, env: { ...process.env, FIXTURE_CS: source, FIXTURE_EXE: target } })
  return readFileSync(target)
}

export function executable(path) {
  return process.platform === 'win32' ? path + '.exe' : path
}

export function writeCli(path, script, options = { mode: 0o755 }) {
  writeFileSync(path, script, options)
  const target = executable(path)
  if (process.platform === 'win32' && !existsSync(target)) {
    if (launcher) writeFileSync(target, launcher)
    else launcher = compile(target)
  }
  return target
}

export function ghPath(dir) {
  const path = join(dir, 'gh')
  // Some tests install their first response after the engine has started.
  // Even then an unexpected request must never fall through to the real gh.
  if (!existsSync(executable(path))) writeCli(path, '#!/usr/bin/env node\nprocess.exit(1)\n')
  return dir + delimiter + process.env.PATH
}
