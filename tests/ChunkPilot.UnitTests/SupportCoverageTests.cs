using System.Text.Json;
using ChunkPilot.Core;
using ChunkPilot.Infrastructure;

namespace ChunkPilot.UnitTests;

public sealed class SupportCoverageTests
{
    [Fact]
    public void Each_published_match_is_reachable_from_the_embedded_guide()
    {
        var assembly = typeof(TroubleshootingService).Assembly;
        var codes = new HashSet<string>();
        var ids = new HashSet<string>();
        foreach (var name in assembly.GetManifestResourceNames().Where(name => name.Contains(".Support.", StringComparison.Ordinal)))
        {
            using var source = assembly.GetManifestResourceStream(name)!;
            using var doc = JsonDocument.Parse(source);
            foreach (var entry in doc.RootElement.EnumerateArray())
            {
                var id = entry.GetProperty("id").GetString()!;
                Assert.True(ids.Add(id), id);
                if (!entry.TryGetProperty("code", out var key)) continue;
                var code = key.GetString()!;
                Assert.True(codes.Add(code), code);
                Assert.Equal(id, TroubleshootingService.GuideFor(code));
                foreach (var text in entry.GetProperty("signatures").EnumerateArray())
                {
                    var match = TroubleshootingService.Analyze($"[Server thread/ERROR]: {text.GetString()}").MostLikely;
                    Assert.NotNull(match);
                    Assert.True(match.Code == code, $"{text} expected {code}, got {match.Code}");
                    Assert.Equal(3, match.Steps.Count);
                }
            }
        }
        Assert.True(codes.Count >= 80);
        Assert.True(ids.Count >= 120);
    }

    [Theory]
    [InlineData("java.lang.OutOfMemoryError: Metaspace", "java-metaspace")]
    [InlineData("java.lang.OutOfMemoryError: unable to create native thread", "java-threads")]
    [InlineData("Could not reserve enough space for object heap\nCould not create the Java Virtual Machine", "java-reservation")]
    [InlineData("java.lang.OutOfMemoryError: GC overhead limit exceeded", "java.memory")]
    [InlineData("java.lang.OutOfMemoryError: Direct buffer memory", "java-direct-buffer")]
    [InlineData("Failed to save chunk\nNo space left on device", "storage.full")]
    [InlineData("FAILED TO BIND TO PORT\njava.net.BindException: Cannot assign requested address", "network.bind")]
    [InlineData("java.net.BindException: Address already in use", "port.conflict")]
    [InlineData("FAILED TO BIND TO PORT: Port 25565 is already in use", "port.conflict")]
    [InlineData("Description: Ticking block entity", "world-ticking-block")]
    [InlineData("Exception generating new chunk", "world-generation-crash")]
    [InlineData("Errors in currently selected datapacks prevented the world from loading", "world-datapack")]
    public void Cause_is_specific_to_the_failure(string text, string code)
    {
        var crash = CrashAnalysisService.Analyze(new CrashAnalysisInput { Evidence = [new("Latest log", text)] });
        Assert.Equal(code, crash.Code);
        Assert.NotEmpty(crash.RecommendedSteps);
        Assert.NotEqual(CrashConfidence.Confirmed, crash.Confidence);
    }

    [Theory]
    [InlineData("Found eula.txt and session.lock")]
    [InlineData("[Server thread/INFO]: <Alex> java.lang.OutOfMemoryError: Java heap space")]
    [InlineData("[Server thread/INFO]: [Not Secure] <Alex> Failed to read chunk")]
    [InlineData("Sam issued server command: /say Failed to load world")]
    [InlineData("Player lost connection: Connection reset by peer")]
    [InlineData("Resource pack hash mismatch")]
    [InlineData("Can't keep up! Is the server overloaded?")]
    [InlineData("You are not whitelisted on this server!")]
    public void Chat_and_play_warnings_do_not_become_crash_causes(string line)
    {
        Assert.Equal("unknown", CrashAnalysisService.Analyze(new CrashAnalysisInput { Evidence = [new("Console", line)] }).Code);
    }

    [Fact]
    public void Port_suggestion_skips_configured_values_and_never_leaves_a_listener()
    {
        var all = Enumerable.Range(25565, 32).ToArray();
        Assert.Null(DiagnosticsService.SuggestServerPort(all));
        var port = DiagnosticsService.SuggestServerPort([25565]);
        Assert.NotNull(port);
        Assert.InRange(port.Value, 25566, 25596);
        using var taken = new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback, port.Value);
        taken.Start();
        Assert.Null(DiagnosticsService.SuggestServerPort(all.Except([port.Value])));
    }

    [Fact]
    public void A_ready_modpack_does_not_blame_optional_loader_probes_for_a_later_failure()
    {
        const string probes = "[main/WARN] [mixin/]: Error loading class: java.lang.ClassNotFoundException\n" +
            "[main/ERROR]: Attempted to load class net/minecraft/client/Minecraft for invalid dist DEDICATED_SERVER\n";
        const string loaded = probes + "[Server thread/INFO]: Done (2.478s)! For help, type \"help\"\n";
        Assert.False(TroubleshootingService.Analyze(loaded, reachedReadiness: true).HasLikelyFix);
        Assert.True(TroubleshootingService.Analyze(loaded).HasLikelyFix);
        Assert.True(TroubleshootingService.Analyze(probes + "<Alex> Done (1s)! For help, type", reachedReadiness: true).HasLikelyFix);
        var report = CrashAnalysisService.Analyze(new CrashAnalysisInput
        {
            ReachedReadiness = true,
            Evidence = [new("Console", loaded + "java.lang.OutOfMemoryError: Java heap space")]
        });
        Assert.Equal("java.memory", report.Code);
    }

    [Fact]
    public async Task A_heap_fix_is_scoped_to_this_report_and_never_reapplies_after_a_limit_change()
    {
        var item = new ServerDefinition { Executable = "java.exe", IsManaged = true, MinimumRamMb = 1024,
            MaximumRamMb = 4096, Arguments = "-Xms1024M -Xmx4096M -jar server.jar nogui" };
        var crash = new CrashAnalysisReport { ServerId = item.Id, Confidence = CrashConfidence.HighlyLikely, Code = "java.memory", HeapLimitMbAtCrash = 4096 };
        var snapshot = new ServerSnapshot { Definition = item, State = ServerState.Crashed, LastCrashAnalysis = crash };
        var host = new HostSnapshot { TotalMemoryBytes = 16L << 30, AvailableMemoryBytes = 10L << 30 };
        var offer = Assert.IsType<CrashMemoryOffer>(CrashMemoryAdvice.Recommend(snapshot, host, 0));
        Assert.Equal(5120, offer.ProposedMb);
        var request = new RamUpdateRequest(item.Id, item.MinimumRamMb, offer.ProposedMb, offer.ReportId, offer.CurrentMb);
        Assert.True(CrashMemoryAdvice.Matches(offer, item, request));
        Assert.False(CrashMemoryAdvice.Matches(offer, item, request with { ServerId = Guid.NewGuid() }));
        Assert.False(CrashMemoryAdvice.Matches(offer, item, request with { CrashReportId = Guid.NewGuid() }));
        Assert.False(CrashMemoryAdvice.Matches(offer, item, request with { MaximumRamMb = 24576 }));
        Assert.Null(CrashMemoryAdvice.Recommend(snapshot, host with { AvailableMemoryBytes = 6L << 30 }, 0));
        Assert.Null(CrashMemoryAdvice.Recommend(snapshot, host, 8192));
        Assert.Null(CrashMemoryAdvice.Recommend(snapshot with { State = ServerState.Running }, host, 0));
        Assert.Null(CrashMemoryAdvice.Recommend(snapshot with { LastCrashAnalysis = crash with { Code = "java-native-memory" } }, host, 0));
        Assert.Null(CrashMemoryAdvice.Recommend(snapshot with { Definition = item with { Executable = "launch.bat" } }, host, 0));
        foreach (var extra in new[] { " -Xmx8G", " @user_jvm_args.txt", " -XX:MaxHeapSize=8G", "  custom" })
            Assert.Null(CrashMemoryAdvice.Recommend(snapshot with { Definition = item with { Arguments = item.Arguments + extra } }, host, 0));
        var service = new RamArgumentService(new SafeFileService(new AppDataPaths(Path.GetTempPath())));
        var updated = await service.ApplyAsync(item, request.MinimumRamMb, request.MaximumRamMb);
        Assert.Equal("-Xms1024M -Xmx5120M -jar server.jar nogui", updated.Arguments);
        Assert.Null(CrashMemoryAdvice.Recommend(snapshot with { Definition = updated }, host, 0));
    }
}
