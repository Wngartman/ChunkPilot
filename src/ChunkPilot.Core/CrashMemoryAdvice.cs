namespace ChunkPilot.Core;

public sealed record CrashMemoryOffer(Guid ReportId, int CurrentMb, int ProposedMb, int AvailableMb);

public static class CrashMemoryAdvice
{
    // This is a bounded first experiment after heap exhaustion, not a pack's minimum requirement.
    public static CrashMemoryOffer? Recommend(ServerSnapshot server, HostSnapshot host, int otherActiveLimitsMb)
    {
        var definition = server.Definition;
        var current = definition.MaximumRamMb;
        if (server.State != ServerState.Crashed || server.RootProcessId is > 0 ||
            definition.GameKind != ServerGameKind.Minecraft || !definition.IsManaged ||
            !string.Equals(Path.GetFileNameWithoutExtension(definition.Executable), "java", StringComparison.OrdinalIgnoreCase) ||
            !HasManagedHeapArguments(definition) ||
            server.LastCrashAnalysis is not { Code: "java.memory", Confidence: CrashConfidence.HighlyLikely } report ||
            report.ServerId != definition.Id || report.HeapLimitMbAtCrash != current ||
            server.StartedAt is { } started && started > report.AnalyzedAt ||
            host.AvailableMemoryBytes <= 0 || host.AvailableMemoryBytes > host.TotalMemoryBytes ||
            current is < 512 or >= 24576 || otherActiveLimitsMb < 0 ||
            MemoryAllocationPolicy.ValidatePair(definition.MinimumRamMb, current) is not null)
            return null;

        var available = (int)Math.Min(int.MaxValue, host.AvailableMemoryBytes / (1024 * 1024));
        var total = host.TotalMemoryBytes / (1024 * 1024);
        var reserve = Math.Max(4096, total / 5);
        var ceiling = Math.Min(24576, Math.Min(total - reserve - otherActiveLimitsMb, available - 3072));
        var increment = Math.Clamp((current + 2047) / 2048, 1, 4) * 512;
        var proposed = Math.Min(current + increment, (int)Math.Clamp(ceiling / 512 * 512, 0, 24576));
        return proposed - current >= 512 ? new(report.ReportId, current, proposed, available) : null;
    }

    // Restrict quick fixes to the direct profiles the managed installer produces.
    // A later JVM override, an edited argument file or a quoted path must not silently change the result.
    private static bool HasManagedHeapArguments(ServerDefinition definition)
    {
        var prefix = $"-Xms{definition.MinimumRamMb}M -Xmx{definition.MaximumRamMb}M ";
        var args = definition.Arguments;
        if (!args.StartsWith(prefix, StringComparison.Ordinal) || args.Contains("  ", StringComparison.Ordinal))
            return false;
        var rest = args.AsSpan(prefix.Length);
        return !rest.Contains("-Xmx", StringComparison.OrdinalIgnoreCase) &&
            !rest.Contains("-Xms", StringComparison.OrdinalIgnoreCase) &&
            !rest.Contains("-XX:MaxHeapSize", StringComparison.OrdinalIgnoreCase) &&
            !rest.Contains("user_jvm_args.txt", StringComparison.OrdinalIgnoreCase);
    }

    public static bool Matches(CrashMemoryOffer? offer, ServerDefinition definition, RamUpdateRequest request) =>
        offer is not null && definition.Id == request.ServerId &&
        request.CrashReportId == offer.ReportId && request.ExpectedMaximumMb == offer.CurrentMb &&
        request.MinimumRamMb == definition.MinimumRamMb && request.MaximumRamMb == offer.ProposedMb;
}
