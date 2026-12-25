using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;

// The launcher is the sole owner of a non-inheritable job handle. Enrol it
// BEFORE starting the command so even short-lived intermediaries are covered.
internal static class WindowsJob {
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetInformationJobObject(IntPtr job, int type, ref Limits limits, int size);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

    const int JobObjectExtendedLimitInformation = 9;
    const uint KillOnJobClose = 0x2000;

    // JOBOBJECT_EXTENDED_LIMIT_INFORMATION, Windows x64. All other fields zero.
    [StructLayout(LayoutKind.Explicit, Size = 144)]
    struct Limits { [FieldOffset(16)] public uint LimitFlags; }

    static void OwnTree() {
        var job = CreateJobObject(IntPtr.Zero, null);
        var limits = new Limits { LimitFlags = KillOnJobClose };
        if (job == IntPtr.Zero ||
            !SetInformationJobObject(job, JobObjectExtendedLimitInformation, ref limits, Marshal.SizeOf(limits)) ||
            !AssignProcessToJobObject(job, Process.GetCurrentProcess().Handle))
            throw new Win32Exception();
        // Windows closes the handle on process exit, including forced termination.
    }

    static string Take(string name) {
        string value = Environment.GetEnvironmentVariable(name);
        Environment.SetEnvironmentVariable(name, null);
        return value;
    }

    static int Main() {
        try {
            // Keep the original Windows argv quoting; never pass through a shell.
            string command = Environment.CommandLine;
            int end = command.StartsWith("\"") ? command.IndexOf('"', 1) + 1 : command.IndexOf(' ');
            string args = end < 0 ? "" : command.Substring(end);
            string file = Take("RELAY_JOB_FILE");
            bool workspace = Take("RELAY_JOB_WORKSPACE") == "1";
            if (file != null) {
                OwnTree();
                var parent = Process.GetProcessById(int.Parse(Take("RELAY_JOB_PARENT")));
                parent.Exited += delegate { Environment.Exit(1); };
                parent.EnableRaisingEvents = true;
            } else {
                // codex-acp needs an executable CODEX_PATH, not a JS shebang.
                // Already inside the adapter's job; use the same host as discovery.
                file = Take("RELAY_CODEX_HOST");
                string script = Take("RELAY_CODEX_JS");
                Environment.SetEnvironmentVariable("CODEX_PATH", script);
                args = "\"" + script + "\" " + args;
            }
            var start = new ProcessStartInfo(file, args) {
                UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardOutput = workspace, RedirectStandardError = true
            };
            using (var child = Process.Start(start)) {
                // Redirecting stderr makes .NET explicitly pass our native stdin/stdout
                // handles to console-less ACP and preview processes. Forward raw bytes.
                var errors = child.StandardError.BaseStream.CopyToAsync(Console.OpenStandardError());
                // Only workspace commands wait for writers that outlive the root.
                if (workspace) System.Threading.Tasks.Task.WaitAll(errors,
                    child.StandardOutput.BaseStream.CopyToAsync(Console.OpenStandardOutput()));
                child.WaitForExit();
                if (!workspace) errors.Wait(100);
                return child.ExitCode;
            }
        } catch (Exception error) {
            var native = error as Win32Exception;
            string code = native == null ? "" : native.NativeErrorCode == 2 || native.NativeErrorCode == 3
                ? "ENOENT " : "Win32 " + native.NativeErrorCode + ": ";
            var bytes = System.Text.Encoding.UTF8.GetBytes("abf-job: " + code + error.Message + "\n");
            Console.OpenStandardError().Write(bytes, 0, bytes.Length);
            return 1;
        }
    }
}
