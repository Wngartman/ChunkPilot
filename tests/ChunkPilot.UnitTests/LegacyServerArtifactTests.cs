using System.IO.Compression;
using System.Text.Json;
using ChunkPilot.App.WebUi;
using ChunkPilot.Core;
using ChunkPilot.Infrastructure;

namespace ChunkPilot.UnitTests;

public sealed class LegacyServerArtifactTests : IDisposable
{
    private readonly string root = Path.Combine(Path.GetTempPath(), "ChunkPilot-legacy-artifact-" + Guid.NewGuid().ToString("N"));

    public LegacyServerArtifactTests() => Directory.CreateDirectory(root);

    [Fact]
    public async Task Inspector_accepts_a_bounded_server_jar_without_executing_it()
    {
        var path = CreateJar("server.jar", serverClass: true);

        var result = await new LegacyServerArtifactInspector().InspectAsync(path, "b1.8.1");

        Assert.Equal("b1.8.1", result.MinecraftVersion);
        Assert.Equal("server.jar", result.FileName);
        Assert.Equal(64, result.Sha256.Length);
        Assert.False(result.MatchesOfficialHash);
        Assert.Contains("user-supplied", result.IdentityEvidence, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task Inspector_distinguishes_an_official_hash_mismatch_from_missing_identity()
    {
        var path = CreateJar("hash-mismatch.jar", serverClass: true);
        var inspector = new LegacyServerArtifactInspector();

        var mismatch = await inspector.InspectAsync(path, "1.7.10", new string('0', 40));
        var match = await inspector.InspectAsync(path, "1.7.10", mismatch.Sha1.ToUpperInvariant());

        Assert.False(mismatch.MatchesOfficialHash);
        Assert.Contains("does not match", mismatch.IdentityEvidence, StringComparison.Ordinal);
        Assert.DoesNotContain("no official", mismatch.IdentityEvidence, StringComparison.OrdinalIgnoreCase);
        Assert.True(match.MatchesOfficialHash);
        Assert.Equal(mismatch.Sha256, match.Sha256);
        Assert.Equal(new FileInfo(path).Length, match.SizeBytes);
    }

    [Fact]
    public async Task Inspector_rejects_a_client_or_malformed_jar()
    {
        var path = CreateJar("client.jar", serverClass: false);

        var error = await Assert.ThrowsAsync<InvalidDataException>(
            () => new LegacyServerArtifactInspector().InspectAsync(path, "b1.8"));

        Assert.Contains("server", error.Message, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task Opaque_token_is_version_bound_single_use_and_detects_source_changes()
    {
        var now = new DateTimeOffset(2026, 8, 20, 16, 0, 0, TimeSpan.Zero);
        var inspector = new LegacyServerArtifactInspector();
        var path = CreateJar("private-server.jar", serverClass: true);
        var artifact = await inspector.InspectAsync(path, "b1.8.1");
        var tokens = new WebUiLegacyArtifactTokenStore(inspector, () => now);
        var token = tokens.Issue(artifact);

        var rendererJson = JsonSerializer.Serialize(token, WebUiProtocol.Json);
        Assert.DoesNotContain(root, rendererJson, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("private-server.jar" + Path.DirectorySeparatorChar, rendererJson, StringComparison.OrdinalIgnoreCase);
        await Assert.ThrowsAsync<ArgumentException>(() => tokens.ConsumeAsync("b1.8", token.Token, CancellationToken.None));

        token = tokens.Issue(artifact);
        await File.AppendAllTextAsync(path, "changed");
        await Assert.ThrowsAnyAsync<Exception>(() => tokens.ConsumeAsync("b1.8.1", token.Token, CancellationToken.None));

        path = CreateJar("second.jar", serverClass: true);
        artifact = await inspector.InspectAsync(path, "1.0");
        token = tokens.Issue(artifact);
        _ = await tokens.ConsumeAsync("1.0", token.Token, CancellationToken.None);
        await Assert.ThrowsAsync<ArgumentException>(() => tokens.ConsumeAsync("1.0", token.Token, CancellationToken.None));

        token = tokens.Issue(artifact);
        now = now.AddMinutes(6);
        await Assert.ThrowsAsync<ArgumentException>(() => tokens.ConsumeAsync("1.0", token.Token, CancellationToken.None));
    }

    [Theory]
    [InlineData("1.0", MinecraftReleaseKind.Release)]
    [InlineData("b1.8", MinecraftReleaseKind.Beta)]
    [InlineData("b1.8.1", MinecraftReleaseKind.Beta)]
    public void Exact_historical_targets_have_a_curated_Java_and_headless_launch_profile(
        string version, MinecraftReleaseKind kind)
    {
        var profile = MinecraftLaunchProfileResolver.Resolve(version, kind,
            new DateTimeOffset(2011, 9, 15, 0, 0, 0, TimeSpan.Zero));

        Assert.Equal(8, JavaRuntimePolicy.TryRequiredMajorForMinecraft(version));
        Assert.True(profile.IsResolved);
        Assert.Equal(MinecraftLaunchProfileKind.LegacyNogui, profile.Kind);
        Assert.True(profile.Capabilities.StatusQuery);
    }

    [Fact]
    public void Reviewed_user_artifact_unblocks_only_its_exact_historical_creation_plan()
    {
        var version = new VanillaVersionOption
        {
            VersionId = "b1.8.1",
            HasServerDownload = false,
            RequiredJavaMajor = 8,
            LaunchProfile = MinecraftLaunchProfileResolver.Resolve("b1.8.1", MinecraftReleaseKind.Beta,
                new DateTimeOffset(2011, 9, 19, 0, 0, 0, TimeSpan.Zero))
        };
        var plan = new VanillaCreationPlan
        {
            ServerName = "Historical fixture",
            Version = version,
            Eula = new VanillaEulaAcceptance
            {
                Accepted = true,
                AcceptedAtUtc = DateTimeOffset.UtcNow,
                SourceUrl = VanillaEulaAcceptance.OfficialSourceUrl
            },
            UserSuppliedArtifact = new UserSuppliedServerArtifact
            {
                NativePath = @"D:\fixture\server.jar",
                FileName = "server.jar",
                MinecraftVersion = "b1.8.1",
                SizeBytes = 1024,
                Sha256 = new string('a', 64)
            }
        };

        Assert.Empty(plan.Problems());
        Assert.Contains("different Minecraft version",
            string.Join(' ', (plan with { UserSuppliedArtifact = plan.UserSuppliedArtifact with { MinecraftVersion = "1.0" } }).Problems()),
            StringComparison.OrdinalIgnoreCase);
    }

    [Theory]
    [InlineData("a1.0.15", "a0.1.0", false, "Done! For help")]
    [InlineData("a1.2.6", "a0.2.8", false, "Done! For help")]
    [InlineData("b1.2_02", "b1.2_01", false, "Done! For help")]
    [InlineData("b1.7.3", "b1.7.3", false, "Done (")]
    [InlineData("b1.8.1", "b1.8.1", true, "Done (")]
    [InlineData("1.0", "1.0.0", true, "Done (")]
    [InlineData("1.2.4", "1.2.4", true, "Done (")]
    public void Historical_import_requires_a_matched_client_and_managed_profile(
        string id, string serverId, bool status, string ready)
    {
        var kind = id[0] == 'b' ? MinecraftReleaseKind.Beta :
            id[0] == 'a' ? MinecraftReleaseKind.Alpha : MinecraftReleaseKind.Release;
        var profile = MinecraftLaunchProfileResolver.Resolve(id, kind, null);
        var option = new VanillaVersionOption { VersionId = id, RequiredJavaMajor = JavaRuntimePolicy.TryRequiredMajorForMinecraft(id),
            LaunchProfile = profile };
        Assert.True(option.AcceptsHistoricalJar);
        Assert.False((option with { HasServerDownload = true }).AcceptsHistoricalJar);
        Assert.False((option with { RequiredJavaMajor = 21 }).AcceptsHistoricalJar);
        Assert.Equal(ready, profile.ReadinessPattern);
        Assert.Equal(status, profile.Capabilities.StatusQuery);
        var mapping = Assert.IsType<HistoricalServerProfile>(HistoricalServerProfiles.ForClient(id));
        Assert.Equal(serverId, mapping.ServerId);
        Assert.Same(mapping, HistoricalServerProfiles.ForHash(mapping.Sha256));
    }

    [Theory]
    [InlineData("a1.0.14")]
    [InlineData("a1.2.60")]
    [InlineData("b1.7.30")]
    [InlineData("rd-132211")]
    [InlineData("c0.30_01c")]
    public void Unknown_or_earlier_clients_never_inherit_an_smp_profile(string id)
    {
        Assert.Null(HistoricalServerProfiles.ForClient(id));
        Assert.False(MinecraftLaunchProfileResolver.Resolve(id, MinecraftReleaseKind.Alpha, null).IsResolved);
    }

    [Fact]
    public void Historical_save_completion_requires_console_evidence_and_preserves_custom_commands()
    {
        var alpha = new ServerDefinition { MinecraftVersion = "a1.2.6", Ecosystem = ServerEcosystem.Vanilla };
        Assert.True(GameServerRuntimeProfiles.IsSaveConfirmation(alpha, "2026-12-27 06:51:21 [INFO] CONSOLE: Save complete."));
        Assert.False(GameServerRuntimeProfiles.IsSaveConfirmation(alpha, "[INFO] <Player> CONSOLE: Save complete."));
        Assert.False(GameServerRuntimeProfiles.IsSaveConfirmation(alpha, "[INFO] CONSOLE: Forcing save.."));
        Assert.False(GameServerRuntimeProfiles.SavesOnStopOnly(alpha));
        var first = alpha with { MinecraftVersion = "a1.0.15" };
        Assert.True(GameServerRuntimeProfiles.SavesOnStopOnly(first));
        const string generationFailure = "java.lang.ClassCastException: cw cannot be cast to cl";
        Assert.True(GameServerRuntimeProfiles.IsAlphaWorldFailure(first, generationFailure));
        Assert.False(GameServerRuntimeProfiles.IsAlphaWorldFailure(first, "<Player> " + generationFailure));
        Assert.True(GameServerRuntimeProfiles.IsAlphaWorldFailure(first with { MinecraftVersion = "a1.0.16" },
            "java.lang.ClassCastException: j cannot be cast to cp"));
        Assert.False(GameServerRuntimeProfiles.IsAlphaWorldFailure(first with { MinecraftVersion = "1.20.1" }, generationFailure));
        Assert.False(GameServerRuntimeProfiles.SavesOnStopOnly(first with { SaveCommand = "custom" }));
        Assert.False(GameServerRuntimeProfiles.SavesOnStopOnly(first with { Ecosystem = ServerEcosystem.Custom }));
    }

    private string CreateJar(string fileName, bool serverClass)
    {
        var path = Path.Combine(root, fileName);
        using var archive = ZipFile.Open(path, ZipArchiveMode.Create);
        Write(archive, "META-INF/MANIFEST.MF", "Manifest-Version: 1.0\nMain-Class: net.minecraft.server.MinecraftServer\n");
        for (var index = 0; index < 30; index++)
            Write(archive, index == 0 && serverClass
                ? "net/minecraft/server/MinecraftServer.class"
                : $"net/minecraft/client/Fixture{index}.class", "fixture");
        return path;
    }

    private static void Write(ZipArchive archive, string name, string content)
    {
        var entry = archive.CreateEntry(name, CompressionLevel.NoCompression);
        using var writer = new StreamWriter(entry.Open());
        writer.Write(content);
    }

    public void Dispose()
    {
        if (Directory.Exists(root)) Directory.Delete(root, recursive: true);
    }
}
