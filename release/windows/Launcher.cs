// Vell's native Windows console launcher. No shell, download or elevation.
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;

[assembly: AssemblyTitle("Vell")]
[assembly: AssemblyDescription("Vell CLI native launcher")]
[assembly: AssemblyProduct("Vell")]
[assembly: AssemblyCompany("Vell Project")]
[assembly: AssemblyFileVersion("1.0.0.0")]
[assembly: AssemblyVersion("1.0.0.0")]

internal static class Launcher
{
    static readonly Regex Shim = new Regex(
        "^@echo off\\r?\\nrem Vell managed launcher v1\\r?\\nsetlocal DisableDelayedExpansion\\r?\\n\"([^\"\\r\\n]+)\" \"([^\"\\r\\n]+)\" %\\*\\r?\\nexit /b %errorlevel%\\r?\\n$",
        RegexOptions.CultureInvariant);

    static string LocalFile(string value, string expected)
    {
        if (value.Length < 3 || !Char.IsLetter(value[0]) || value[1] != ':' || value[2] != '\\' ||
            !String.Equals(Path.GetFileName(value), expected, StringComparison.OrdinalIgnoreCase) ||
            !String.Equals(Path.GetFullPath(value), value, StringComparison.OrdinalIgnoreCase) ||
            value.IndexOfAny(new char[] {'%', '"', ';', '\r', '\n'}) >= 0 ||
            !File.Exists(value) || (File.GetAttributes(value) & FileAttributes.ReparsePoint) != 0)
            throw new InvalidDataException("The managed Vell command contains an invalid executable or script path.");
        return value;
    }

    // Windows CreateProcess argv quoting: escape quotes and the preceding
    // backslashes, and double trailing backslashes before the closing quote.
    internal static string QuoteArgument(string arg)
    {
        StringBuilder quoted = new StringBuilder("\"");
        int slash = 0;
        foreach (char c in arg)
        {
            if (c == '\\') { slash++; continue; }
            if (c == '"') quoted.Append('\\', slash * 2 + 1);
            else quoted.Append('\\', slash);
            slash = 0;
            quoted.Append(c);
        }
        quoted.Append('\\', slash * 2);
        quoted.Append('"');
        return quoted.ToString();
    }

    public static int Main(string[] args)
    {
        try
        {
            string shim = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "vell.cmd");
            FileInfo f = new FileInfo(shim);
            if (!f.Exists || f.Length > 16384 || (f.Attributes & FileAttributes.ReparsePoint) != 0)
                throw new InvalidDataException("Vell's managed command is missing. Reinstall Vell.");
            Match command = Shim.Match(File.ReadAllText(shim, Encoding.ASCII));
            if (!command.Success) throw new InvalidDataException("The managed Vell command has an unexpected format.");
            string node = LocalFile(command.Groups[1].Value, "node.exe");
            string script = LocalFile(command.Groups[2].Value, "launch.mjs");
            StringBuilder arguments = new StringBuilder(QuoteArgument(script));
            foreach (string arg in args) arguments.Append(' ').Append(QuoteArgument(arg));
            ProcessStartInfo start = new ProcessStartInfo(node, arguments.ToString());
            start.UseShellExecute = false;
            start.WorkingDirectory = Environment.CurrentDirectory;
            // The child shares the console and receives Ctrl+C directly.
            Console.CancelKeyPress += delegate(object sender, ConsoleCancelEventArgs e) { e.Cancel = true; };
            using (Process child = Process.Start(start))
            {
                if (child == null) throw new InvalidOperationException("Could not start the installed Node.js.");
                child.WaitForExit();
                return child.ExitCode;
            }
        }
        catch (Exception error)
        {
            Console.Error.WriteLine("Vell: " + error.Message);
            return 1;
        }
    }
}
