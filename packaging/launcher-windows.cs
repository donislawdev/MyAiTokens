// The program that people start: it runs the app with the Node.js that comes with it, in the same window.
// There is nothing here that the app does, only what has to work before the app can say anything itself.
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;

[assembly: AssemblyTitle("My AI Tokens")]
[assembly: AssemblyProduct("My AI Tokens")]
[assembly: AssemblyCompany("DonislawDev")]
[assembly: AssemblyDescription("Chat and code with AI models through your own API keys, with a limit on what you spend.")]
[assembly: AssemblyCopyright("Copyright (C) 2026 DonislawDev. Licensed under the GNU General Public License version 3.")]
[assembly: TargetFramework(".NETFramework,Version=v4.8")]

static class Launcher
{
    [DllImport("kernel32.dll")]
    static extern uint GetConsoleProcessList(uint[] ids, uint size);

    static int Main()
    {
        string folder = AppDomain.CurrentDomain.BaseDirectory;
        string node = Path.Combine(folder, "runtime", "node.exe"), app = Path.Combine(folder, "app", "server.ts");
        int code = 1;
        if (!File.Exists(node) || !File.Exists(app))
        {
            // Windows shows what is inside a ZIP like a folder, and starting a program there unpacks that one file alone.
            Console.Error.WriteLine("\nMy AI Tokens could not start, because the files it needs are not beside it.\nIf you opened it inside the ZIP file, extract the whole ZIP first and start the program from the new folder.\n");
        }
        else
        {
            try { Console.Title = "My AI Tokens"; } catch (IOException) { }
            // Ctrl+C reaches the app as well, which then saves its work and ends. This program waits for that.
            Console.CancelKeyPress += delegate(object sender, ConsoleCancelEventArgs pressed) { pressed.Cancel = true; };
            string arguments = "--disable-warning=ExperimentalWarning \"--env-file-if-exists=" + Path.Combine(folder, ".env") + "\" \"" + app + "\" " + OwnArguments();
            try
            {
                using (Process running = Process.Start(new ProcessStartInfo(node, arguments) { UseShellExecute = false }))
                {
                    running.WaitForExit();
                    code = running.ExitCode;
                }
            }
            catch (System.ComponentModel.Win32Exception problem) { Console.Error.WriteLine("\nMy AI Tokens could not start.\n" + problem.Message + "\n" + node + "\n"); }
        }
        // A window that was opened for this program closes with it, and nobody could read what went wrong.
        if (code != 0 && !Console.IsInputRedirected && GetConsoleProcessList(new uint[2], 2) == 1)
        {
            Console.Error.WriteLine("Press any key to close this window.");
            Console.ReadKey(true);
        }
        return code;
    }

    // Everything after the name of this program, exactly as it was written.
    static string OwnArguments()
    {
        string line = Environment.CommandLine;
        int end = line.StartsWith("\"") ? line.IndexOf('"', 1) + 1 : line.IndexOf(' ');
        return end <= 0 ? "" : line.Substring(end).Trim();
    }
}
