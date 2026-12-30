// Vell user-level self-extracting installer. Framework-only, no network access.
// The release build embeds the separately verified User-Setup ZIP and SHA256.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Windows.Forms;

[assembly: AssemblyTitle("Vell Setup")]
[assembly: AssemblyDescription("Per-user installer for Vell")]
[assembly: AssemblyProduct("Vell")]
[assembly: AssemblyCompany("Vell Project")]

internal static class Installer
{
    const long MaxMember = 32L * 1024 * 1024;
    const long MaxTotal = 512L * 1024 * 1024;
    const int MaxMembers = 20000;
    static readonly Regex Reserved = new Regex(
        @"^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    static readonly Regex VersionPattern = new Regex(@"^v(\d+)\.(\d+)\.(\d+)(?:\r?\n)?$");

    [STAThread]
    public static int Main(string[] args)
    {
        bool quiet = false, uninstall = false;
        foreach (string arg in args)
        {
            switch (arg.ToLowerInvariant())
            {
                case "/quiet": case "--quiet": quiet = true; break;
                case "/uninstall": case "--uninstall": uninstall = true; break;
                case "/?": case "--help":
                    Console.WriteLine("Vell Setup [/quiet] [/uninstall]\nRequires official Node.js 22.18+; no admin or downloads.");
                    return 0;
                default: Console.Error.WriteLine("Unknown option: " + arg); return 2;
            }
        }
        string temp = null;
        try
        {
            // Require a real independently installed Node executable. Do not
            // search the working directory, portable ZIP, or invoke a shell.
            string node = FindNode();
            CheckNodeVersion(node);
            if (!quiet)
            {
                string action = uninstall ? "Remove the Vell command? Installed releases and history will remain." :
                    "Install Vell for this Windows user? Node.js is already available. No administrator access or download is needed.";
                if (MessageBox.Show(action, "Vell Setup", MessageBoxButtons.OKCancel, MessageBoxIcon.Information) != DialogResult.OK)
                    return 0;
            }

            Assembly assembly = Assembly.GetExecutingAssembly();
            string expected;
            using (StreamReader reader = new StreamReader(RequireResource(assembly, "payload.sha256")))
                expected = reader.ReadToEnd().Trim().ToLowerInvariant();
            if (!Regex.IsMatch(expected, "^[a-f0-9]{64}$"))
                throw new InvalidDataException("Installer digest is malformed.");
            using (Stream payload = RequireResource(assembly, "payload.zip"))
            {
                if (!payload.CanSeek || payload.Length > MaxTotal)
                    throw new InvalidDataException("Installer payload exceeds its size limit.");
                using (SHA256 sha = SHA256.Create())
                {
                    string actual = BitConverter.ToString(sha.ComputeHash(payload)).Replace("-", "").ToLowerInvariant();
                    if (!String.Equals(expected, actual, StringComparison.Ordinal))
                        throw new InvalidDataException("Embedded setup archive checksum mismatch.");
                }
                payload.Position = 0;
                temp = NewTempDirectory();
                Extract(payload, temp);
            }
            string setup = Path.Combine(temp, "install-vell.mjs");
            string runtime = Path.Combine(temp, "runtime", "SHA256SUMS.txt");
            if (!File.Exists(setup) || !File.Exists(runtime))
                throw new InvalidDataException("Incomplete setup archive.");
            ProcessStartInfo start = new ProcessStartInfo(node, Quote(setup) + (uninstall ? " --uninstall" : ""));
            start.WorkingDirectory = temp;
            start.UseShellExecute = false;
            using (Process process = Process.Start(start))
            {
                if (process == null) throw new InvalidOperationException("Could not start official Node.js.");
                // The child owns its terminal output and the user-level
                // launcher update. Wait for its actual completion status.
                process.WaitForExit();
                if (process.ExitCode != 0)
                    throw new InvalidOperationException("Vell setup failed (exit " + process.ExitCode + "). See the console output.");
            }
            if (!quiet)
                MessageBox.Show(uninstall ?
                    "Vell's user command was removed. Projects, history, and release folders were not deleted." :
                    "Vell was installed. Open a new terminal, run vell doctor, then vell setup. If needed, run vell.cmd.",
                    "Vell Setup", MessageBoxButtons.OK, MessageBoxIcon.Information);
            return 0;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine("Vell Setup: " + error.Message);
            if (!quiet) MessageBox.Show(error.Message, "Vell Setup", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
        finally
        {
            if (temp != null)
            {
                try { Directory.Delete(temp, true); }
                catch (IOException) { Console.Error.WriteLine("Temporary setup files remain: " + temp); }
                catch (UnauthorizedAccessException) { Console.Error.WriteLine("Temporary setup files remain: " + temp); }
            }
        }
    }

    static Stream RequireResource(Assembly assembly, string name)
    {
        Stream stream = assembly.GetManifestResourceStream(name);
        if (stream == null) throw new InvalidDataException("Missing embedded installer resource.");
        return stream;
    }

    static string NewTempDirectory()
    {
        string root = Path.Combine(Path.GetTempPath(), "Vell-Setup-" + Guid.NewGuid().ToString("N"));
        if (Directory.Exists(root) || File.Exists(root)) throw new IOException("Temporary setup location already exists.");
        Directory.CreateDirectory(root);
        if ((File.GetAttributes(root) & FileAttributes.ReparsePoint) != 0)
            throw new IOException("Refusing redirected temporary setup directory.");
        return root;
    }

    internal static string SafeMember(string name)
    {
        if (String.IsNullOrEmpty(name) || name.Length > 1024 || name.IndexOf('\\') >= 0)
            throw new InvalidDataException("Invalid archive member.");
        string[] parts = name.Split('/');
        foreach (string part in parts)
        {
            if (part.Length == 0 || part.Length > 255 || part == "." || part == ".." ||
                part.EndsWith(".") || part.EndsWith(" ") || Reserved.IsMatch(part) ||
                part.IndexOfAny(new char[] {':', '<', '>', '"', '|', '?', '*'}) >= 0)
                throw new InvalidDataException("Unsafe archive member.");
            foreach (char c in part)
                if (Char.IsControl(c)) throw new InvalidDataException("Control character in archive path.");
        }
        return String.Join(Path.DirectorySeparatorChar.ToString(), parts);
    }

    internal static void Extract(Stream data, string root)
    {
        long total = 0;
        HashSet<string> names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        string prefix = Path.GetFullPath(root) + Path.DirectorySeparatorChar;
        using (ZipArchive zip = new ZipArchive(data, ZipArchiveMode.Read, true))
        {
            if (zip.Entries.Count > MaxMembers) throw new InvalidDataException("Too many archive entries.");
            foreach (ZipArchiveEntry member in zip.Entries)
            {
                string relative = SafeMember(member.FullName);
                // Never construct links: only new regular files are created.
                // Require bounded files and reject duplicate/case aliases.
                if (!names.Add(relative) || member.Length < 0 || member.Length > MaxMember ||
                    total + member.Length > MaxTotal)
                    throw new InvalidDataException("Duplicate or oversized archive member.");
                total += member.Length;
                string output = Path.GetFullPath(Path.Combine(root, relative));
                if (!output.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("Archive path escapes setup directory.");
                Directory.CreateDirectory(Path.GetDirectoryName(output));
                using (Stream source = member.Open())
                using (FileStream file = new FileStream(output, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    byte[] buffer = new byte[81920];
                    long length = 0;
                    int count;
                    while ((count = source.Read(buffer, 0, buffer.Length)) > 0)
                    {
                        length += count;
                        if (length > member.Length || length > MaxMember)
                            throw new InvalidDataException("Archive member exceeded declared size.");
                        file.Write(buffer, 0, count);
                    }
                    if (length != member.Length) throw new InvalidDataException("Incomplete archive member.");
                }
            }
        }
    }

    static string FindNode()
    {
        string paths = Environment.GetEnvironmentVariable("PATH") ?? "";
        foreach (string raw in paths.Split(';'))
        {
            string directory = raw.Trim().Trim('"');
            if (directory.Length < 3 || !Char.IsLetter(directory[0]) || directory[1] != ':' ||
                directory[2] != Path.DirectorySeparatorChar) continue;
            string full;
            try { full = Path.GetFullPath(directory); } catch (ArgumentException) { continue; }
            if (String.Equals(full.TrimEnd('\\'), Environment.CurrentDirectory.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase))
                continue;
            string exe = Path.Combine(full, "node.exe");
            if (File.Exists(exe)) return exe;
        }
        throw new FileNotFoundException("Node.js 22.18 or newer is required. Install from nodejs.org, reopen this installer, and ensure node.exe is on PATH.");
    }

    static string Quote(string path)
    {
        if (path.IndexOf('"') >= 0) throw new ArgumentException("Invalid executable path.");
        return "\"" + path + "\"";
    }

    static void CheckNodeVersion(string node)
    {
        ProcessStartInfo start = new ProcessStartInfo(node, "--version");
        start.UseShellExecute = false;
        start.CreateNoWindow = true;
        start.RedirectStandardOutput = true;
        using (Process child = Process.Start(start))
        {
            if (child == null) throw new InvalidOperationException("Node.js version probe failed.");
            if (!child.WaitForExit(10000))
            {
                child.Kill();
                throw new InvalidOperationException("Node.js version probe timed out.");
            }
            string version = child.StandardOutput.ReadToEnd();
            Match match = VersionPattern.Match(version);
            int major, minor;
            if (child.ExitCode != 0 || !match.Success || !Int32.TryParse(match.Groups[1].Value, out major) ||
                !Int32.TryParse(match.Groups[2].Value, out minor) || major < 22 || (major == 22 && minor < 18))
                throw new InvalidOperationException("Node.js 22.18 or newer is required.");
        }
    }
}
