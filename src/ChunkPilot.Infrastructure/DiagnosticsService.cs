using System.IO.Compression;
using System.Net;
using System.Net.Sockets;
using System.Text;
using ChunkPilot.Core;

namespace ChunkPilot.Infrastructure;

public sealed class DiagnosticsService
{
    private readonly AppDataPaths paths;
    private readonly JarInventoryService jars;
    private readonly SafeFileService files;

    public DiagnosticsService(AppDataPaths paths, JarInventoryService jars)
    {
        this.paths = paths;
        this.jars = jars;
        files = new SafeFileService(paths);
    }

    public Task<IReadOnlyList<DiagnosticFinding>> AnalyzeAsync(ServerDefinition server,
        CancellationToken cancellationToken = default) =>
        AnalyzeAsync(new ServerSnapshot { Definition = server, State = ServerState.Stopped }, cancellationToken);

    public async Task<IReadOnlyList<DiagnosticFinding>> AnalyzeAsync(ServerSnapshot snapshot,
        CancellationToken cancellationToken = default)
    {
        var server = snapshot.Definition;
        var results = new List<DiagnosticFinding>();
        results.Add(CheckPath("server.path", "Server folder", server.RootPath, directory: true));
        results.Add(CheckPath("launch.executable", "Launch executable", server.Executable, directory: false));
        results.Add(CheckPath("launch.working", "Working directory", server.WorkingDirectory, directory: true));

        if (!Directory.Exists(server.RootPath)) return results;
        if (server.GameKind == ServerGameKind.Minecraft)
        {
            var eula = files.ResolveWithinRoot(server.RootPath, "eula.txt", mustExist: false);
            var agreement = await ReadTailAsync(eula, 8192, cancellationToken).ConfigureAwait(false);
            var setting = agreement.Split('\n').Select(row => row.Trim().Split('=', 2, StringSplitOptions.TrimEntries))
                .LastOrDefault(parts => parts.Length == 2 && parts[0].Equals("eula", StringComparison.OrdinalIgnoreCase));
            if (setting?[1].Equals("false", StringComparison.OrdinalIgnoreCase) == true)
                results.Add(Finding("eula.rejected", FindingSeverity.Error, "Minecraft EULA not accepted",
                    "eula=false", "Review the Minecraft EULA before starting.", eula, 100));
        }
        if (snapshot.State is ServerState.Stopped or ServerState.Crashed && snapshot.RootProcessId is not > 0)
            results.Add(await CheckPortAsync(server.Port, cancellationToken).ConfigureAwait(false));
        results.Add(CheckDisk(server.RootPath));
        var log = await TroubleshootAsync(snapshot, cancellationToken).ConfigureAwait(false);
        foreach (var match in log.Matches)
            results.Add(Finding(match.Code, FindingSeverity.Warning, match.Title,
                match.Evidence, match.Summary, "", match.Confidence) with { SuggestedAction = match.Steps[0] });

        var inventory = jars.Inventory(server);
        foreach (var duplicate in inventory.Where(entry => entry.DuplicateId).GroupBy(entry => entry.Id, StringComparer.OrdinalIgnoreCase))
            results.Add(Finding("jar.duplicate", FindingSeverity.Warning, $"Duplicate mod/plugin ID: {duplicate.Key}",
                string.Join(", ", duplicate.Select(item => item.FileName)),
                "Multiple enabled jars claim the same ID and may prevent startup.", server.RootPath, 90));

        if (server.Executable.EndsWith("cmd.exe", StringComparison.OrdinalIgnoreCase) &&
            server.Arguments.Contains(" start ", StringComparison.OrdinalIgnoreCase))
            results.Add(Finding("console.detached", FindingSeverity.Warning, "Launch may detach the server console",
                server.Arguments, "A START command can detach Java from captured stdin/stdout.",
                server.Executable, 75));
        return results;
    }

    /// <summary>
    /// Reads the bounded tail of the live console, latest logs, and newest crash report, then ranks
    /// known fixes. Files are opened read/shared so diagnosis never blocks or changes the server.
    /// </summary>
    public async Task<TroubleshootingReport> TroubleshootAsync(
        ServerSnapshot snapshot,
        CancellationToken cancellationToken = default)
    {
        var live = TroubleshootingService.Analyze(snapshot);
        if (live.HasLikelyFix) return live;
        var root = snapshot.Definition.RootPath;
        var logs = files.ResolveWithinRoot(root, "logs", mustExist: false);
        var reports = files.ResolveWithinRoot(root, "crash-reports", mustExist: false);
        var candidates = new[] { Path.Combine(logs, "latest.log"), Path.Combine(logs, "debug.log") }
            .Concat(NewestCrashReports(reports, 2));
        foreach (var path in candidates)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var safe = files.ResolveWithinRoot(root, Path.GetRelativePath(root, path), mustExist: false);
            if (!File.Exists(safe) || snapshot.StartedAt is { } start && File.GetLastWriteTimeUtc(safe) < start.UtcDateTime)
                continue;
            var tail = await ReadTailAsync(safe, 128 * 1024, cancellationToken).ConfigureAwait(false);
            var report = TroubleshootingService.Analyze(tail, snapshot.Definition.Port, snapshot.LastStartReachedReadiness);
            if (report.HasLikelyFix) return report;
        }
        return new();
    }

    public async Task<string> CreateDiagnosticBundleAsync(
        ServerDefinition server,
        IReadOnlyList<ActivityEntry> activity,
        CancellationToken cancellationToken = default)
    {
        Directory.CreateDirectory(paths.DiagnosticBundles);
        var target = Path.Combine(paths.DiagnosticBundles,
            $"{Sanitize(server.Name)}-{DateTime.Now:yyyyMMdd-HHmmss}.zip");
        await using var stream = new FileStream(target, FileMode.CreateNew, FileAccess.Write, FileShare.None,
            64 * 1024, FileOptions.Asynchronous);
        using var archive = new ZipArchive(stream, ZipArchiveMode.Create, leaveOpen: true);
        await AddTextAsync(archive, "launch.txt", BuildLaunchSummary(server), cancellationToken).ConfigureAwait(false);
        var json = new System.Text.Json.JsonSerializerOptions(ProtocolJson.Options) { WriteIndented = true };
        await AddTextAsync(archive, "activity.json", SecretRedactor.Redact(
            System.Text.Json.JsonSerializer.Serialize(activity, json)), cancellationToken).ConfigureAwait(false);
        await AddTextAsync(archive, "inventory.json", SecretRedactor.Redact(
            System.Text.Json.JsonSerializer.Serialize(jars.Inventory(server), json)), cancellationToken).ConfigureAwait(false);

        foreach (var file in DiagnosticFiles(server.RootPath).Take(30))
        {
            cancellationToken.ThrowIfCancellationRequested();
            var info = new FileInfo(files.ResolveWithinRoot(server.RootPath,
                Path.GetRelativePath(server.RootPath, file), mustExist: true));
            if (info.Length > 10 * 1024 * 1024)
                continue;
            var entry = archive.CreateEntry("server/" + Path.GetRelativePath(server.RootPath, file).Replace('\\', '/'), CompressionLevel.Optimal);
            await using var input = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite, 64 * 1024, FileOptions.Asynchronous);
            await using var output = entry.Open();
            using var reader = new StreamReader(input, detectEncodingFromByteOrderMarks: true);
            using var writer = new StreamWriter(output, new UTF8Encoding(false), leaveOpen: true);
            var redacted = SecretRedactor.Redact(await reader.ReadToEndAsync(cancellationToken).ConfigureAwait(false));
            await writer.WriteAsync(redacted.AsMemory(), cancellationToken).ConfigureAwait(false);
        }
        return target;
    }

    private static DiagnosticFinding CheckPath(string code, string label, string path, bool directory)
    {
        var exists = directory ? Directory.Exists(path) : File.Exists(path);
        return exists
            ? Finding(code, FindingSeverity.Pass, $"{label} exists", path, "", path, 100)
            : Finding(code, FindingSeverity.Error, $"{label} is missing", path,
                "The launch profile points to a path that does not exist.", path, 100);
    }

    // A temporary exclusive bind tests the local TCP port without opening a listener.
    // The user still reviews the draft and saves it through the normal settings flow.
    public static int? SuggestServerPort(IEnumerable<int> configured)
    {
        var reserved = configured.ToHashSet();
        foreach (var port in Enumerable.Range(25565, 32))
        {
            if (reserved.Contains(port)) continue;
            try
            {
                using var socket = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp);
                socket.ExclusiveAddressUse = true;
                socket.Bind(new IPEndPoint(IPAddress.Any, port));
                return port;
            }
            catch (SocketException) { /* Occupied or excluded by Windows. */ }
        }
        return null;
    }

    private static async Task<DiagnosticFinding> CheckPortAsync(int port, CancellationToken cancellationToken)
    {
        try
        {
            using var listener = new TcpListener(IPAddress.Loopback, port);
            listener.Start();
            listener.Stop();
            await Task.CompletedTask.ConfigureAwait(false);
            return Finding("port.available", FindingSeverity.Pass, $"Port {port} is available",
                "A local bind test succeeded.", "", "", 95);
        }
        catch (SocketException exception)
        {
            return exception.SocketErrorCode == SocketError.AddressAlreadyInUse
                ? Finding("port.conflict", FindingSeverity.Warning, $"Port {port} is already in use",
                    exception.Message, "Another server or application may own the configured port.", "", 90)
                : Finding("network-bind-unspecified", FindingSeverity.Warning, $"Could not test port {port}",
                    exception.SocketErrorCode.ToString(), "The local bind test failed. Check the address and Windows policy.", "", 80);
        }
        finally
        {
            cancellationToken.ThrowIfCancellationRequested();
        }
    }

    private static DiagnosticFinding CheckDisk(string path)
    {
        try
        {
            var drive = new DriveInfo(Path.GetPathRoot(path)!);
            var low = drive.AvailableFreeSpace < 5L * 1024 * 1024 * 1024 ||
                      drive.AvailableFreeSpace < drive.TotalSize * 0.05;
            return Finding("disk.free", low ? FindingSeverity.Warning : FindingSeverity.Pass,
                low ? "Disk space is low" : "Disk space is adequate",
                $"{drive.AvailableFreeSpace / 1024d / 1024 / 1024:F1} GiB free on {drive.Name}",
                low ? "Backups, logs, or world saves may fail if free space is exhausted." : "", drive.Name, 100);
        }
        catch (IOException exception)
        {
            return Finding("disk.unavailable", FindingSeverity.Unavailable, "Disk space is unavailable",
                exception.Message, "", path, 70);
        }
    }

    private IEnumerable<string> DiagnosticFiles(string root)
    {
        foreach (var relative in new[] { "logs/latest.log", "logs/debug.log", "server.properties", "eula.txt" })
        {
            var path = Path.Combine(root, relative.Replace('/', Path.DirectorySeparatorChar));
            if (File.Exists(path))
                yield return path;
        }
        foreach (var directoryName in new[] { "crash-reports" })
        {
            var directory = files.ResolveWithinRoot(root, directoryName, mustExist: false);
            if (!Directory.Exists(directory))
                continue;
            foreach (var file in Directory.EnumerateFiles(directory).OrderByDescending(File.GetLastWriteTimeUtc).Take(10))
                yield return file;
        }
        foreach (var file in Directory.EnumerateFiles(root, "hs_err_pid*.log").Take(10))
            yield return file;
    }

    private static IEnumerable<string> NewestCrashReports(string directory, int count)
    {
        if (!Directory.Exists(directory))
            return [];
        try
        {
            return Directory.EnumerateFiles(directory, "*.txt")
                .OrderByDescending(File.GetLastWriteTimeUtc)
                .Take(count)
                .ToArray();
        }
        catch (IOException)
        {
            return [];
        }
        catch (UnauthorizedAccessException)
        {
            return [];
        }
    }

    private static async Task<string> ReadTailAsync(string path, int maximumBytes, CancellationToken cancellationToken)
    {
        if (!File.Exists(path))
            return "";
        try
        {
            await using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite,
                64 * 1024, FileOptions.Asynchronous | FileOptions.SequentialScan);
            if (stream.Length > maximumBytes)
                stream.Seek(-maximumBytes, SeekOrigin.End);
            using var reader = new StreamReader(stream, detectEncodingFromByteOrderMarks: true);
            return await reader.ReadToEndAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (IOException)
        {
            return "";
        }
        catch (UnauthorizedAccessException)
        {
            return "";
        }
    }

    private static string BuildLaunchSummary(ServerDefinition server) => SecretRedactor.Redact($"""
        Name: {server.Name}
        Root: {server.RootPath}
        Ecosystem: {server.Ecosystem}
        Minecraft: {server.MinecraftVersion}
        Working directory: {server.WorkingDirectory}
        Executable: {server.Executable}
        Arguments: {server.Arguments}
        Environment:
        {string.Join(Environment.NewLine, SecretRedactor.RedactEnvironment(server.Environment).Select(pair => $"{pair.Key}={pair.Value}"))}
        """);

    private static async Task AddTextAsync(ZipArchive archive, string name, string text, CancellationToken cancellationToken)
    {
        var entry = archive.CreateEntry(name, CompressionLevel.Optimal);
        await using var stream = entry.Open();
        await using var writer = new StreamWriter(stream, new UTF8Encoding(false), leaveOpen: false);
        await writer.WriteAsync(text.AsMemory(), cancellationToken).ConfigureAwait(false);
    }

    private static DiagnosticFinding Finding(
        string code, FindingSeverity severity, string title, string evidence,
        string cause, string path, int confidence) =>
        new()
        {
            Code = code,
            Severity = severity,
            Title = title,
            Evidence = SecretRedactor.Redact(evidence),
            LikelyCause = cause,
            SuggestedAction = SuggestedAction(code),
            RelevantPath = path
        };

    private static string SuggestedAction(string code) => code switch
    {
        "port.conflict" => "Stop the conflicting process or configure a different server-port.",
        "disk.free" => "Free disk space or move backups to another local drive.",
        "eula.rejected" => "Review Mojang's EULA and edit eula.txt manually if accepted.",
        _ => "Review the cited evidence and relevant file before changing the server."
    };


    private static string Sanitize(string value)
    {
        foreach (var invalid in Path.GetInvalidFileNameChars())
            value = value.Replace(invalid, '_');
        return value;
    }

}
