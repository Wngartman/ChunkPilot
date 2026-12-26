using System.Buffers;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace ChunkPilot.Core;

/// <summary>A locally-derived, explainable diagnosis for server-hosting failures.</summary>
public sealed record TroubleshootingMatch
{
    public string Code { get; init; } = "";
    public string Title { get; init; } = "";
    public string Summary { get; init; } = "";
    public int Confidence { get; init; }
    public string ConfidenceLabel => Confidence >= 93
        ? "Highly likely"
        : "Possible";
    public string Evidence { get; init; } = "";
    public IReadOnlyList<string> Steps { get; init; } = [];
}

/// <summary>Ranked fixes inferred from a server snapshot or an activity failure.</summary>
public sealed record TroubleshootingReport
{
    public IReadOnlyList<TroubleshootingMatch> Matches { get; init; } = [];
    public TroubleshootingMatch? MostLikely => Matches.Count > 0 ? Matches[0] : null;
    public bool HasLikelyFix => MostLikely is not null;
}

/// <summary>
/// Ranks known Minecraft and Java server failures using only local error/log text. The rules are
/// deliberately deterministic: the UI can show exactly what matched and never uploads a log.
/// </summary>
public static class TroubleshootingService
{
    private sealed record Guide(string Id, string? Code, int Confidence, string Title, string Summary,
        string[] Signatures, string[] Steps);

    private static readonly Guide[] Rules = LoadRules();
    private static readonly Dictionary<string, Guide> ByCode = Rules.ToDictionary(rule => rule.Code!);
    private static readonly SearchValues<string> Signals = SearchValues.Create(
        Rules.SelectMany(rule => rule.Signatures).Concat(["which is missing", " is already in use", "requires Java "]).ToArray(),
        StringComparison.OrdinalIgnoreCase);

    private static Guide[] LoadRules()
    {
        var assembly = typeof(TroubleshootingService).Assembly;
        var json = new JsonSerializerOptions(JsonSerializerDefaults.Web);
        return assembly.GetManifestResourceNames()
            .Where(name => name.Contains(".Support.", StringComparison.Ordinal) && name.EndsWith(".json", StringComparison.Ordinal))
            .Order(StringComparer.Ordinal)
            .SelectMany(name =>
            {
                using var stream = assembly.GetManifestResourceStream(name)!;
                return JsonSerializer.Deserialize<Guide[]>(stream, json)!;
            })
            .Where(guide => guide.Code is not null)
            .OrderByDescending(guide => guide.Confidence)
            .ToArray();
    }

    public static string GuideFor(string code) =>
        ByCode.TryGetValue(code, out var guide) ? guide.Id : "server-stopped-unexpectedly";

    // A failed login or a provider throttle is useful during play but cannot explain a process exit.
    internal static bool CanExplainExit(string code) =>
        ByCode.TryGetValue(code, out var rule) && rule.Confidence >= 82 &&
        code is not ("auth.session" or "whitelist-denied" or "players-banned" or "players-full"
            or "players-flying" or "players-pack" or "client-server-version-mismatch" or "network-rcon"
            or "network-proxy" or "modpack-client-server-mismatch" or "backup-failed" or "backup-verify"
            or "restore-unsafe") || code == "java-missing-heap-detail";

    public static TroubleshootingReport Analyze(ServerSnapshot? snapshot)
    {
        if (snapshot is null) return new();
        var lines = snapshot.Console.TakeLast(250)
            .Where(line => snapshot.StartedAt is null || line.Timestamp >= snapshot.StartedAt)
            .Select(line => line.Text);
        return Analyze(string.Join('\n', lines.Append(snapshot.LastError)), snapshot.Definition.Port,
            snapshot.LastStartReachedReadiness);
    }

    public static TroubleshootingReport Analyze(ActivityEntry? activity) =>
        activity is null ? new() : Analyze(activity.Error);

    public static TroubleshootingReport Analyze(string? text, int? configuredPort = null, bool reachedReadiness = false) =>
        AnalyzeText(text, configuredPort, false, reachedReadiness);

    internal static TroubleshootingReport AnalyzeText(string? text, int? configuredPort, bool crash, bool reachedReadiness)
    {
        if (string.IsNullOrWhiteSpace(text)) return new();
        var tail = text.AsSpan(Math.Max(0, text.Length - 131072));
        if (!tail.ContainsAny(Signals)) return new();
        var matches = new Dictionary<string, TroubleshootingMatch>();
        foreach (var raw in tail.EnumerateLines())
        {
            // Optional mixin probes can look fatal while a pack is loading. Only discard
            // earlier lines after a verified ready state and a real Minecraft ready marker.
            if (reachedReadiness && raw.Contains("Done (", StringComparison.Ordinal) &&
                raw.Contains(")! For help, type", StringComparison.Ordinal) && !IsChat(raw.ToString()))
            {
                matches.Clear();
                continue;
            }
            if (!raw.ContainsAny(Signals)) continue;
            var line = raw[..Math.Min(4096, raw.Length)].Trim().ToString();
            if (IsChat(line)) continue;
            Guide? selected = null;
            var specificity = 0;
            foreach (var rule in Rules)
            {
                var length = MatchLength(rule, line);
                // A BindException often includes the concrete cause on the same line.
                if (length > 0 && rule.Code == "network-bind-unspecified") length = 1;
                if (length <= specificity) continue;
                selected = rule;
                specificity = length;
            }
            // Resolve the specific event before filtering nonfatal events. A resource pack
            // hash warning must not turn into a generic launch-integrity crash.
            if (selected?.Code is not { } code || crash && !CanExplainExit(code)) continue;
            var port = code == "port.conflict" ? PortIn(line) ?? configuredPort : null;
            var safe = SecretRedactor.Redact(line);
            matches[code] = new TroubleshootingMatch
            {
                Code = code,
                Title = port is null ? selected.Title : $"Port {port} is already in use",
                Summary = selected.Summary,
                Confidence = selected.Confidence,
                Evidence = safe.Length > 280 ? safe[..277] + "..." : safe,
                Steps = selected.Steps
            };
        }
        if (matches.Count > 1)
        {
            if (matches.ContainsKey("network.bind") || matches.ContainsKey("port.conflict"))
                matches.Remove("network-bind-unspecified");
            if (matches.ContainsKey("java-reservation") || matches.ContainsKey("java-native-memory"))
                matches.Remove("java.arguments");
        }
        return new TroubleshootingReport
        {
            Matches = matches.Values.OrderByDescending(match => match.Confidence)
                .ThenBy(match => match.Title, StringComparer.OrdinalIgnoreCase).Take(3).ToArray()
        };
    }

    private static int MatchLength(Guide rule, string line)
    {
        const StringComparison ignore = StringComparison.OrdinalIgnoreCase;
        var longest = 0;
        foreach (var signature in rule.Signatures)
            if (signature.Length > longest && line.Contains(signature, ignore)) longest = signature.Length;
        if (longest > 0) return longest;
        var variableMatch = rule.Code switch
        {
            "mod.dependency" => line.Contains("which is missing", ignore) &&
                (line.Contains("requires ", ignore) || line.Contains("depends on ", ignore)),
            "port.conflict" => line.Contains(" is already in use", ignore) && PortIn(line) is not null,
            "java.version" => line.Contains("requires Java ", ignore) &&
                Regex.IsMatch(line, @"requires java (?:version )?\d+", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant),
            _ => false
        };
        return variableMatch ? 20 : 0;
    }

    private static int? PortIn(string line) =>
        int.TryParse(Regex.Match(line, @"\bport\s+(\d{1,5})\b", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)
            .Groups[1].Value, out var port) && port is > 0 and <= 65535 ? port : null;

    public static bool IsChat(string line) =>
        line.Contains("[CHAT]", StringComparison.OrdinalIgnoreCase) ||
        line.Contains(" issued server command:", StringComparison.OrdinalIgnoreCase) ||
        line.Contains('<') && Regex.IsMatch(line, @"(?:^|:\s*)(?:\[Not Secure\]\s*)?<[^>\r\n]{1,64}>\s",
            RegexOptions.CultureInvariant | RegexOptions.NonBacktracking);
}
