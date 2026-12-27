using System.Diagnostics;
using ChunkPilot.Agent;
using ChunkPilot.Core;
using ChunkPilot.Infrastructure;
using Microsoft.Extensions.Logging;

namespace ChunkPilot.IntegrationTests;

public sealed class ManagedServerIntegrationTests : IAsyncLifetime
{
    private readonly string root = Path.Combine(Path.GetTempPath(), "ChunkPilot-integration-" + Guid.NewGuid().ToString("N"));
    private AppDataPaths paths = null!;
    private ChunkPilotStore store = null!;
    private ILoggerFactory loggerFactory = null!;

    public async Task InitializeAsync()
    {
        Directory.CreateDirectory(root);
        paths = new AppDataPaths(Path.Combine(root, "appdata"));
        store = new ChunkPilotStore(paths);
        await store.InitializeAsync();
        loggerFactory = LoggerFactory.Create(builder => builder.SetMinimumLevel(LogLevel.Warning));
    }

    [Fact(Timeout = 30_000)]
    public async Task Start_captures_console_save_confirms_and_stop_exits_cleanly()
    {
        await using var server = CreateManaged("normal");
        var start = await server.StartAsync();
        Assert.True(start.Success, start.Message);
        var persistedIdentity = await store.GetProcessIdentityAsync(server.Definition.Id);
        Assert.NotNull(persistedIdentity);
        Assert.NotEqual(ProcessCreationIdentity.Unknown, persistedIdentity.ProcessCreationTicks);
        using (var live = System.Diagnostics.Process.GetProcessById(persistedIdentity.ProcessId))
        {
            Assert.True(ProcessIdentityPolicy.MatchesProcessInstance(
                persistedIdentity, live.Id, ProcessCreationIdentity.Of(live.SafeHandle),
                live.MainModule!.FileName, out _));
        }
        var save = await server.SaveAsync();
        Assert.True(save.Success, save.Message);
        var stop = await server.StopAsync(saveFirst: true);
        Assert.True(stop.Success, stop.Message);
        var snapshot = server.Snapshot(500);
        Assert.Equal(ServerState.Stopped, snapshot.State);
        Assert.Contains(snapshot.Console, line => line.Text.Contains("Done (0.123s)", StringComparison.Ordinal));
        Assert.Contains(snapshot.Console, line => line.Text.Contains("Saved the game", StringComparison.Ordinal));
        Assert.Contains(snapshot.Console, line => line.Text.Contains("Stopping server", StringComparison.Ordinal));
    }

    [Fact(Timeout = 30_000)]
    public async Task Stop_releases_configured_port_before_reporting_success()
    {
        var port = GetFreePort();
        var definition = Definition("normal") with
        {
            Port = port,
            Environment = new Dictionary<string, string>
            {
                ["CHUNKPILOT_FAKE_STATUS_PORT"] = port.ToString(System.Globalization.CultureInfo.InvariantCulture)
            }
        };
        await using var server = new ManagedServer(definition, new ProcessStatisticsProvider(),
            new MinecraftStatusClient(), store, paths, loggerFactory.CreateLogger<ManagedServer>(),
            consoleCapacity: 2_000);

        var start = await server.StartAsync();
        Assert.True(start.Success, start.Message);
        Assert.True(IsPortListening(port), $"Fixture never listened on {port}.");

        var stop = await server.StopAsync(saveFirst: true);

        Assert.True(stop.Success, stop.Message);
        Assert.Contains($"released port {port}", stop.Message, StringComparison.OrdinalIgnoreCase);
        Assert.False(IsPortListening(port), $"Port {port} was still listening after StopAsync succeeded.");
    }

    [Fact(Timeout = 30_000)]
    public async Task Connection_evidence_tracks_exact_loopback_process_without_changing_saved_intent_or_files()
    {
        var port = GetFreePort();
        var definition = Definition("normal") with
        {
            Ecosystem = ServerEcosystem.NeoForge, MinecraftVersion = "1.21.1", Port = port,
            CreationNetworkingPreference = VanillaNetworkingPreference.HomeNetwork,
            Environment = new Dictionary<string, string> { ["CHUNKPILOT_FAKE_STATUS_PORT"] = port.ToString() }
        };
        var properties = Path.Combine(definition.RootPath, "server.properties");
        var original = $"# owned connection fixture\r\nserver-ip=127.0.0.1\r\nserver-port={port}\r\nonline-mode=true\r\n";
        await File.WriteAllTextAsync(properties, original);
        await using var server = new ManagedServer(definition, new ProcessStatisticsProvider(), new MinecraftStatusClient(),
            store, paths, loggerFactory.CreateLogger<ManagedServer>());
        Assert.True((await server.StartAsync()).Success);
        try
        {
            await server.RefreshConnectionEvidenceAsync();
            var snapshot = server.Snapshot(0);
            var summary = ServerConnectionSummaryPolicy.Build(snapshot, NetworkMode.HomeNetwork, "10.0.0.141", DateTimeOffset.UtcNow);
            Assert.Equal("Only on this computer", summary.Badge);
            Assert.Equal($"127.0.0.1:{port}", summary.Address);
            Assert.True(summary.RequestedAudienceNotApplied);
            Assert.Null(summary.LanAddress);
            Assert.Equal(snapshot.RootProcessCreationTicks, snapshot.ConnectionEvidence.Listener.ProcessCreationTicks);
            using var testHost = Process.GetCurrentProcess();
            Assert.Empty(ServerConnectionObserver.Observe(testHost, port).BindAddresses); // Never adopt the other process's port.
            Assert.Equal(original, await File.ReadAllTextAsync(properties));
            Assert.Equal(VanillaNetworkingPreference.HomeNetwork, server.Definition.CreationNetworkingPreference);
            var oldIdentity = snapshot.RootProcessCreationTicks;
            Assert.True((await server.RestartAsync()).Success);
            Assert.NotEqual(oldIdentity, server.Snapshot(0).RootProcessCreationTicks);
            // A refresh may still be throttled; a previous attempt's observation never survives Start.
            var restarted = server.Snapshot(0);
            Assert.False(restarted.ConnectionEvidence.Listener.ExactOwnerVerified);
            Assert.Equal(original, await File.ReadAllTextAsync(properties));
        }
        finally { Assert.True((await server.StopAsync()).Success); }
        var stoppedSummary = ServerConnectionSummaryPolicy.Build(server.Snapshot(0), NetworkMode.HomeNetwork, "10.0.0.141", DateTimeOffset.UtcNow);
        Assert.Equal("Server stopped", stoppedSummary.Badge);
        Assert.False(stoppedSummary.ListenerVerified);
        Assert.False(IsPortListening(port));
    }

    [Fact(Timeout = 30_000)]
    public async Task Stop_closes_a_batch_wrapper_left_at_pause_after_java_releases_the_port()
    {
        var port = GetFreePort();
        var serverRoot = Path.Combine(root, "servers", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(serverRoot);
        var script = Path.Combine(serverRoot, "run.bat");
        await File.WriteAllTextAsync(script,
            $"@echo off\r\n{CommandLineQuoter.QuoteWindowsArgument(DotnetPath())} " +
            $"{CommandLineQuoter.QuoteWindowsArgument(FakeServerDll())} normal\r\npause\r\n");
        var definition = Definition("normal") with
        {
            RootPath = serverRoot,
            WorkingDirectory = serverRoot,
            Executable = Environment.GetEnvironmentVariable("COMSPEC") ?? @"C:\Windows\System32\cmd.exe",
            Arguments = CommandLineQuoter.BuildCmdArguments(script),
            Port = port,
            Environment = new Dictionary<string, string>
            {
                ["CHUNKPILOT_FAKE_STATUS_PORT"] = port.ToString(System.Globalization.CultureInfo.InvariantCulture)
            }
        };
        await using var server = new ManagedServer(definition, new ProcessStatisticsProvider(),
            new MinecraftStatusClient(), store, paths, loggerFactory.CreateLogger<ManagedServer>(),
            consoleCapacity: 2_000);

        Assert.True((await server.StartAsync()).Success);
        var stop = await server.StopAsync(saveFirst: true);

        Assert.True(stop.Success, stop.Message);
        Assert.Equal(ServerState.Stopped, server.State);
        Assert.False(IsPortListening(port));
        Assert.Contains(server.Snapshot(200).Console,
            line => line.Text.Contains("leftover launcher script", StringComparison.OrdinalIgnoreCase));
    }

    [Fact(Timeout = 35_000)]
    public async Task Restart_orders_save_stop_then_new_start()
    {
        await using var server = CreateManaged("normal");
        Assert.True((await server.StartAsync()).Success);
        var restart = await server.RestartAsync();
        Assert.True(restart.Success, restart.Message);
        var lines = server.Snapshot(1_000).Console.Select(line => line.Text).ToArray();
        var saveIndex = Array.FindIndex(lines, line => line.Contains("Saved the game", StringComparison.Ordinal));
        var stopIndex = Array.FindIndex(lines, line => line.Contains("Stopping server", StringComparison.Ordinal));
        var secondStart = Array.FindLastIndex(lines, line => line.Contains("Starting fake Minecraft server", StringComparison.Ordinal));
        Assert.True(saveIndex >= 0 && stopIndex > saveIndex && secondStart > stopIndex,
            $"Observed indexes save={saveIndex}, stop={stopIndex}, secondStart={secondStart}");
        var finalStop = await server.StopAsync();
        Assert.True(finalStop.Success, finalStop.Message);
    }

    [Fact(Timeout = 30_000)]
    public async Task Ordinary_start_records_observation_without_creating_autostart_authority()
    {
        await using var server = CreateManaged("normal");

        Assert.True((await server.StartAsync()).Success);
        var running = Assert.Single(await store.GetRunningStatesAsync(), state =>
            state.ServerId == server.Definition.Id);
        Assert.Equal(AutostartMode.Never, running.AutostartMode);
        Assert.True(running.WasRunning);

        Assert.True((await server.StopAsync()).Success);
        var stopped = Assert.Single(await store.GetRunningStatesAsync(), state =>
            state.ServerId == server.Definition.Id);
        Assert.Equal(AutostartMode.Never, stopped.AutostartMode);
        Assert.False(stopped.WasRunning);
        Assert.Equal(LifecycleIntentKind.ManualStop, stopped.LastIntent);

        var deliberateRestart = await server.StartAsync();
        Assert.True(deliberateRestart.Success, deliberateRestart.Message);
        Assert.Equal(ServerState.Running, server.State);
        Assert.True((await server.StopAsync()).Success);
    }

    [Fact(Timeout = 30_000)]
    public async Task Manual_stop_preempts_an_in_progress_restart_and_prevents_the_new_start()
    {
        var definition = Definition("normal") with { RestartDelaySeconds = 10 };
        await using var server = new ManagedServer(definition, new ProcessStatisticsProvider(),
            new MinecraftStatusClient(), store, paths, loggerFactory.CreateLogger<ManagedServer>());
        Assert.True((await server.StartAsync()).Success);

        var restart = server.RestartAsync();
        var deadline = DateTimeOffset.UtcNow.AddSeconds(5);
        while (server.State is not (ServerState.Restarting or ServerState.Stopped) &&
               DateTimeOffset.UtcNow < deadline)
            await Task.Delay(25);

        var stop = await server.StopAsync(saveFirst: false).WaitAsync(TimeSpan.FromSeconds(3));
        Assert.True(stop.Success, stop.Message);
        try
        {
            _ = await restart;
        }
        catch (OperationCanceledException)
        {
            // Manual Stop owns the cancellation; the restart must not continue into another start.
        }
        await Task.Delay(250);
        Assert.Equal(ServerState.Stopped, server.State);
        Assert.Single(server.Snapshot(1_000).Console, line =>
            line.Text.Contains("Starting fake Minecraft server", StringComparison.Ordinal));
    }

    [Fact(Timeout = 30_000)]
    public async Task Duplicate_stop_joins_the_serial_lifecycle_and_both_calls_finish()
    {
        await using var server = CreateManaged("slow-stop");
        Assert.True((await server.StartAsync()).Success);

        var first = server.StopAsync(saveFirst: false);
        var deadline = DateTimeOffset.UtcNow.AddSeconds(3);
        while (server.State != ServerState.Stopping && DateTimeOffset.UtcNow < deadline)
            await Task.Delay(25);
        var second = server.StopAsync(saveFirst: false);

        var results = await Task.WhenAll(first, second).WaitAsync(TimeSpan.FromSeconds(8));
        Assert.All(results, result => Assert.True(result.Success, result.Message));
        Assert.Equal(ServerState.Stopped, server.State);
    }

    [Fact(Timeout = 35_000)]
    public async Task Stop_reports_an_actionable_failure_when_an_operation_ignores_cancellation()
    {
        await using var server = CreateManaged("normal");
        Assert.True((await server.StartAsync()).Success);
        var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var uncooperative = server.RunExclusiveDataOperationAsync(
            "Uncooperative fixture operation",
            requireStopped: false,
            saveIfRunning: false,
            freezeWorldSaving: false,
            async _ =>
            {
                entered.TrySetResult();
                await release.Task;
                return true;
            });
        await entered.Task.WaitAsync(TimeSpan.FromSeconds(2));

        var timer = Stopwatch.StartNew();
        var blocked = await server.StopAsync(saveFirst: false);
        timer.Stop();

        Assert.False(blocked.Success);
        Assert.Contains("could not take control", blocked.Message, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("did not cancel", blocked.Message, StringComparison.OrdinalIgnoreCase);
        Assert.InRange(timer.Elapsed, TimeSpan.FromSeconds(9), TimeSpan.FromSeconds(14));
        Assert.Equal(ServerState.Running, server.State);

        release.TrySetResult();
        Assert.True(await uncooperative);
        var final = await server.StopAsync(saveFirst: false);
        Assert.True(final.Success, final.Message);
        Assert.Equal(ServerState.Stopped, server.State);
    }

    [Fact(Timeout = 20_000)]
    public async Task Stop_reconciles_to_stopped_when_the_owned_process_already_exited()
    {
        var definition = Definition("crash") with { CrashRestartEnabled = false };
        await using var server = new ManagedServer(definition, new ProcessStatisticsProvider(),
            new MinecraftStatusClient(), store, paths, loggerFactory.CreateLogger<ManagedServer>());
        Assert.True((await server.StartAsync()).Success);
        await WaitForStateAsync(server, ServerState.Crashed, timeoutSeconds: 12);

        var stop = await server.StopAsync(saveFirst: false);

        Assert.True(stop.Success, stop.Message);
        Assert.Equal(ServerState.Stopped, server.State);
    }

    [Fact(Timeout = 30_000)]
    public async Task Terraria_uses_the_shared_owned_lifecycle_without_minecraft_status_or_save_commands()
    {
        var definition = Definition("terraria") with
        {
            GameKind = ServerGameKind.Terraria,
            GameVersion = "1.4.5.6",
            MinecraftVersion = "",
            SaveCommand = "save",
            SaveFallbackCommand = "save",
            SaveConfirmationPattern = "World saved",
            StopCommand = "exit",
            ReadinessPattern = "Listening on port"
        };
        await using var server = new ManagedServer(definition, new ProcessStatisticsProvider(),
            new MinecraftStatusClient(), store, paths, loggerFactory.CreateLogger<ManagedServer>(),
            consoleCapacity: 2_000);

        var start = await server.StartAsync();
        Assert.True(start.Success, start.Message);
        Assert.True((await server.SendCommandAsync("playing")).Success);
        Assert.True((await server.SaveAsync()).Success);
        await Task.Delay(2_200);
        var running = server.Snapshot(200);
        Assert.Equal(ServerState.Running, running.State);
        Assert.Null(running.OnlinePlayers);
        Assert.Equal(PlayerStatusSource.Unsupported, running.PlayerStatus?.Source);
        Assert.DoesNotContain(running.Console, line => line.Text.Contains("save-all", StringComparison.OrdinalIgnoreCase));

        var stop = await server.StopAsync(saveFirst: true);
        Assert.True(stop.Success, stop.Message);
        var stopped = server.Snapshot(200);
        Assert.Equal(ServerState.Stopped, stopped.State);
        Assert.Contains(stopped.Console, line => line.Text.Contains("World saved", StringComparison.Ordinal));
        Assert.Contains(stopped.Console, line => line.Text.Contains("Server stopped", StringComparison.Ordinal));
    }

    [Fact(Timeout = 35_000)]
    public async Task Restartable_data_operation_keeps_restart_ownership_inside_the_agent()
    {
        await using var server = CreateManaged("normal");
        Assert.True((await server.StartAsync()).Success);
        var marker = Path.Combine(server.Definition.RootPath, "plugin-change.marker");

        var result = await server.RunExclusiveRestartableDataOperationAsync(
            "applying a fixture plugin",
            restartIfRunning: true,
            _ =>
            {
                File.WriteAllText(marker, "applied");
                return Task.FromResult(marker);
            },
            (_, _) => throw new Xunit.Sdk.XunitException("Rollback must not run after a healthy restart."));

        Assert.Equal(marker, result);
        Assert.Equal(ServerState.Running, server.State);
        Assert.True(File.Exists(marker));
        var finalStop = await server.StopAsync();
        Assert.True(finalStop.Success, finalStop.Message);
    }

    [Fact(Timeout = 40_000)]
    public async Task Restartable_data_operation_rolls_back_a_change_that_breaks_startup()
    {
        await using var server = CreateManaged("normal");
        Assert.True((await server.StartAsync()).Success);
        var original = server.Definition;
        var rolledBack = false;

        var error = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            server.RunExclusiveRestartableDataOperationAsync(
                "applying a fixture plugin",
                restartIfRunning: true,
                _ =>
                {
                    server.UpdateDefinition(server.Definition with
                    {
                        Executable = Path.Combine(server.Definition.RootPath, "missing-java.exe")
                    });
                    return Task.FromResult(original);
                },
                (previous, _) =>
                {
                    server.UpdateDefinition(previous);
                    rolledBack = true;
                    return Task.CompletedTask;
                }));

        Assert.Contains("restored", error.Message, StringComparison.OrdinalIgnoreCase);
        Assert.True(rolledBack);
        Assert.Equal(ServerState.Running, server.State);
        Assert.Equal(original.Executable, server.Definition.Executable);
        Assert.True((await server.StopAsync()).Success);
    }

    [Fact(Timeout = 35_000)]
    public async Task Port_definition_change_waits_for_restart_when_process_is_running()
    {
        await using var server = CreateManaged("normal");
        Assert.True((await server.StartAsync()).Success);
        var oldPort = server.Definition.Port;

        server.UpdateDefinition(server.Definition with { Port = oldPort + 1 });

        Assert.Equal(oldPort, server.Snapshot().Definition.Port);
        Assert.True((await server.StopAsync(saveFirst: false)).Success);
        Assert.True((await server.StartAsync()).Success);
        Assert.Equal(oldPort + 1, server.Snapshot().Definition.Port);
        Assert.True((await server.StopAsync(saveFirst: false)).Success);
    }

    [Fact(Timeout = 30_000)]
    public async Task Save_falls_back_for_old_server_command()
    {
        await using var server = CreateManaged("old-save", saveTimeoutSeconds: 2);
        Assert.True((await server.StartAsync()).Success);
        var save = await server.SaveAsync();
        Assert.True(save.Success, save.Message);
        var lines = server.Snapshot(500).Console.Select(line => line.Text).ToArray();
        Assert.Contains(lines, line => line.Contains("> save-all flush", StringComparison.Ordinal));
        Assert.Contains(lines, line => line.Contains("> save-all", StringComparison.Ordinal));
        Assert.True((await server.StopAsync()).Success);
    }

    [Fact(Timeout = 25_000)]
    public async Task Shutdown_timeout_never_forces_without_explicit_call()
    {
        await using var server = CreateManaged("ignore-stop", shutdownTimeoutSeconds: 2);
        Assert.True((await server.StartAsync()).Success);
        var stop = await server.StopAsync(saveFirst: true);
        Assert.False(stop.Success);
        Assert.True(stop.RequiresForceConfirmation);
        Assert.Equal(ServerState.Unresponsive, server.State);
        var force = await server.ForceTerminateAsync();
        Assert.True(force.Success, force.Message);
        Assert.Equal(ServerState.Stopped, server.State);
    }

    [Fact(Timeout = 25_000)]
    public async Task Real_process_statistics_are_sampled()
    {
        await using var server = CreateManaged("normal");
        Assert.True((await server.StartAsync()).Success);
        await Task.Delay(2_500);
        var snapshot = server.Snapshot();
        Assert.NotNull(snapshot.CurrentStatistics);
        Assert.True(snapshot.CurrentStatistics.ProcessCount >= 1);
        Assert.True(snapshot.CurrentStatistics.WorkingSetBytes > 0);
        Assert.True((await server.StopAsync()).Success);
    }

    [Theory(Timeout = 25_000)]
    [InlineData("bind-failure", "already in use")]
    [InlineData("known-startup-failure", "could not be opened")]
    [InlineData("immediate-crash", "code 7")]
    [InlineData("conflicting-startup-failures", "could not bind")]
    public async Task Startup_failure_preserves_the_most_specific_evidence(string mode, string expected)
    {
        await using var server = CreateManaged(mode);
        var result = await server.StartAsync();
        Assert.False(result.Success);
        Assert.Contains(expected, result.Message, StringComparison.OrdinalIgnoreCase);
        var snapshot = server.Snapshot();
        Assert.Contains(expected, snapshot.LastError, StringComparison.OrdinalIgnoreCase);
        Assert.False(snapshot.LastStartReachedReadiness);
    }

    [Fact(Timeout = 40_000)]
    public async Task New_process_attempt_starts_a_fresh_metric_series()
    {
        await using var server = CreateManaged("normal");
        var firstStart = await server.StartAsync();
        await Task.Delay(2_500);
        var firstCount = server.Snapshot().RecentStatistics.Count;
        var firstStop = await server.StopAsync(saveFirst: false);

        var secondAttemptBegan = DateTimeOffset.UtcNow;
        var secondStart = await server.StartAsync();
        await Task.Delay(2_500);
        var second = server.Snapshot();
        var timestampsAreCurrent = second.RecentStatistics.All(sample => sample.Timestamp >= secondAttemptBegan);
        var secondStop = await server.StopAsync(saveFirst: false);
        if (!secondStop.Success)
            await server.ForceTerminateAsync();
        Assert.True(firstStart.Success, firstStart.Message);
        Assert.True(firstCount >= 1, $"First attempt produced {firstCount} samples.");
        Assert.True(firstStop.Success, firstStop.Message);
        Assert.True(secondStart.Success, secondStart.Message);
        Assert.True(second.RecentStatistics.Count >= 1, $"Second attempt produced {second.RecentStatistics.Count} samples.");
        Assert.True(secondStop.Success, secondStop.Message);
        Assert.True(timestampsAreCurrent,
            $"Second attempt began {secondAttemptBegan:O}; oldest sample was {second.RecentStatistics.Min(sample => sample.Timestamp):O}.");
    }

    [Fact(Timeout = 40_000)]
    public async Task Multiple_servers_run_and_stop_concurrently_through_supervisor()
    {
        var backups = new BackupService(paths, store);
        await using var supervisor = new ServerSupervisor(store, paths, new ProcessStatisticsProvider(),
            new MinecraftStatusClient(), backups, loggerFactory);
        await supervisor.InitializeAsync();
        // This case intentionally starts and stops two child processes at once. Keep the
        // fixture deadline strict, but leave enough scheduler headroom for a loaded test host.
        var first = Definition("normal") with
        {
            Id = Guid.NewGuid(),
            Name = "First",
            ShutdownTimeoutSeconds = 10
        };
        var second = Definition("stderr") with
        {
            Id = Guid.NewGuid(),
            Name = "Second",
            ShutdownTimeoutSeconds = 10
        };
        await supervisor.ImportAsync(first);
        await supervisor.ImportAsync(second);
        var started = await supervisor.StartAllAsync();
        Assert.All(started.Values, result => Assert.True(result.Success, result.Message));
        Assert.Equal(2, (await supervisor.DashboardAsync()).Servers.Count(server => server.State == ServerState.Running));
        var stopped = await supervisor.StopAllAsync();
        foreach (var (serverId, result) in stopped)
        {
            var snapshot = supervisor.Get(serverId).Snapshot(50);
            Assert.True(result.Success,
                $"{snapshot.Definition.Name} ({serverId:D}) failed to stop in state {snapshot.State} " +
                $"with root process {snapshot.RootProcessId?.ToString() ?? "none"}: {result.Message}{Environment.NewLine}" +
                string.Join(Environment.NewLine, snapshot.Console.Select(line => $"[{line.Stream}] {line.Text}")));
        }
    }

    [Fact(Timeout = 30_000)]
    public async Task Application_exit_cancels_cooperative_gate_owner_and_takes_lifecycle_path()
    {
        await using var server = CreateManaged("normal");
        Assert.True((await server.StartAsync()).Success);
        var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var operation = server.RunExclusiveDataOperationAsync("synthetic cooperative operation",
            requireStopped: false, saveIfRunning: false, freezeWorldSaving: false,
            async token =>
            {
                entered.SetResult();
                await Task.Delay(Timeout.InfiniteTimeSpan, token);
                return true;
            });
        await entered.Task;

        var exit = await server.StopForApplicationExitAsync(
            "Application exit", TimeSpan.FromSeconds(2), CancellationToken.None);

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => operation);
        Assert.True(exit.Success, exit.Message);
        Assert.Equal(ServerState.Stopped, server.State);
    }

    [Fact(Timeout = 30_000)]
    public async Task Application_exit_gate_deadline_is_bounded_and_retry_reaches_terminal_state()
    {
        await using var server = CreateManaged("normal");
        Assert.True((await server.StartAsync()).Success);
        var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var operation = server.RunExclusiveDataOperationAsync("synthetic delayed rollback",
            requireStopped: false, saveIfRunning: false, freezeWorldSaving: false,
            async _ =>
            {
                entered.SetResult();
                await release.Task;
                return true;
            });
        await entered.Task;

        var blocked = await server.StopForApplicationExitAsync(
            "Application exit", TimeSpan.FromMilliseconds(50), CancellationToken.None);
        Assert.False(blocked.Success);
        Assert.Contains("remains alive", blocked.Message, StringComparison.OrdinalIgnoreCase);

        release.SetResult();
        await operation;
        var retried = await server.StopForApplicationExitAsync(
            "Application exit", TimeSpan.FromSeconds(2), CancellationToken.None);
        Assert.True(retried.Success, retried.Message);
        Assert.False(server.HasExactOwnedProcessAlive());
    }

    [Fact(Timeout = 30_000)]
    public async Task Application_exit_continues_after_cancelled_operation_failure()
    {
        await using var server = CreateManaged("normal");
        Assert.True((await server.StartAsync()).Success);
        var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var operation = server.RunExclusiveDataOperationAsync("synthetic cancellation rollback failure",
            requireStopped: false, saveIfRunning: false, freezeWorldSaving: false,
            async token =>
            {
                entered.SetResult();
                try
                {
                    await Task.Delay(Timeout.InfiniteTimeSpan, token);
                }
                catch (OperationCanceledException)
                {
                    throw new InvalidOperationException("synthetic rollback failure");
                }
                return true;
            });
        await entered.Task;

        var exit = await server.StopForApplicationExitAsync(
            "Unexpected UI exit", TimeSpan.FromSeconds(2), CancellationToken.None);

        var failure = await Assert.ThrowsAsync<InvalidOperationException>(() => operation);
        Assert.Contains("rollback failure", failure.Message);
        Assert.True(exit.Success, exit.Message);
        Assert.False(server.HasExactOwnedProcessAlive());
    }

    [Fact(Timeout = 30_000)]
    public async Task Legacy_detached_identity_fails_closed_without_killing_same_executable_process()
    {
        using var candidate = new System.Diagnostics.Process
        {
            StartInfo = new System.Diagnostics.ProcessStartInfo
            {
                FileName = DotnetPath(),
                Arguments = $"{CommandLineQuoter.QuoteWindowsArgument(FakeServerDll())} survive-eof",
                WorkingDirectory = root,
                UseShellExecute = false,
                RedirectStandardInput = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                CreateNoWindow = true
            }
        };
        Assert.True(candidate.Start());
        try
        {
            // Windows can return a null MainModule between process creation and image load.
            // Wait for the actual child and keep setup failures inside the cleanup boundary.
            using var ready = new CancellationTokenSource(TimeSpan.FromSeconds(15));
            string? line;
            do
            {
                line = await candidate.StandardOutput.ReadLineAsync(ready.Token);
                Assert.NotNull(line);
            } while (!line.Contains("Done (", StringComparison.Ordinal));
            await using var server = CreateManaged("normal");
            server.MarkDetached(new ProcessIdentity
            {
                ServerId = server.Definition.Id,
                ProcessId = candidate.Id,
                ProcessStartTime = new DateTimeOffset(candidate.StartTime),
                ProcessCreationTicks = ProcessCreationIdentity.Unknown,
                ExecutablePath = Assert.IsType<ProcessModule>(candidate.MainModule).FileName,
                WorkingDirectory = root,
                CommandSignature = "legacy"
            });
            var result = await server.ForceTerminateAsync("Application exit");

            Assert.False(result.Success);
            Assert.Contains("legacy", result.Message, StringComparison.OrdinalIgnoreCase);
            Assert.False(candidate.HasExited);
        }
        finally
        {
            if (!candidate.HasExited)
                candidate.Kill(entireProcessTree: true);
            await candidate.WaitForExitAsync();
        }
    }

    [Fact(Timeout = 35_000)]
    public async Task Application_exit_stop_requests_save_then_graceful_stop_then_exact_bounded_escalation()
    {
        var backups = new BackupService(paths, store);
        await using var supervisor = new ServerSupervisor(store, paths, new ProcessStatisticsProvider(),
            new MinecraftStatusClient(), backups, loggerFactory);
        await supervisor.InitializeAsync();
        var port = GetFreePort();
        var definition = Definition("ignore-stop") with
        {
            Id = Guid.NewGuid(),
            ShutdownTimeoutSeconds = 2,
            Port = port,
            Environment = new Dictionary<string, string>
            {
                ["CHUNKPILOT_FAKE_STATUS_PORT"] = port.ToString(System.Globalization.CultureInfo.InvariantCulture)
            }
        };
        await supervisor.ImportAsync(definition);
        Assert.True((await supervisor.Get(definition.Id).StartAsync()).Success);
        Assert.True(IsPortListening(port));

        var results = await supervisor.StopAllAsync(
            "Unexpected UI exit", escalateOnFailure: true, cancellationToken: CancellationToken.None);

        Assert.True(results[definition.Id].Success, results[definition.Id].Message);
        Assert.Equal(ServerState.Stopped, supervisor.Get(definition.Id).State);
        Assert.False(IsPortListening(port));
        var lines = supervisor.Get(definition.Id).Snapshot(500).Console.Select(line => line.Text).ToArray();
        var save = Array.FindIndex(lines, line => line.Contains("Saved the game", StringComparison.Ordinal));
        var stop = Array.FindIndex(lines, line => line.Contains("> stop", StringComparison.Ordinal));
        Assert.True(save >= 0 && stop > save, $"Observed save={save}, stop={stop}.");
    }

    [Fact(Timeout = 30_000)]
    public async Task Manual_stop_all_remains_distinct_and_does_not_force_an_unresponsive_server()
    {
        var backups = new BackupService(paths, store);
        await using var supervisor = new ServerSupervisor(store, paths, new ProcessStatisticsProvider(),
            new MinecraftStatusClient(), backups, loggerFactory);
        await supervisor.InitializeAsync();
        var definition = Definition("ignore-stop") with
        {
            Id = Guid.NewGuid(),
            ShutdownTimeoutSeconds = 2
        };
        await supervisor.ImportAsync(definition);
        Assert.True((await supervisor.Get(definition.Id).StartAsync()).Success);

        var results = await supervisor.StopAllAsync(
            "Manual", escalateOnFailure: false, cancellationToken: CancellationToken.None);

        Assert.False(results[definition.Id].Success);
        Assert.True(results[definition.Id].RequiresForceConfirmation);
        Assert.Equal(ServerState.Unresponsive, supervisor.Get(definition.Id).State);
        Assert.True((await supervisor.Get(definition.Id).ForceTerminateAsync()).Success);
    }

    [Fact(Timeout = 30_000)]
    public async Task Supported_server_launch_adds_nogui_and_keeps_console_capture()
    {
        var definition = Definition("normal") with { Ecosystem = ServerEcosystem.Vanilla, RunInBackground = true };
        await using var server = new ManagedServer(definition, new ProcessStatisticsProvider(), new MinecraftStatusClient(),
            store, paths, loggerFactory.CreateLogger<ManagedServer>(), consoleCapacity: 2_000);
        Assert.True((await server.StartAsync()).Success);
        var snapshot = server.Snapshot(100);
        Assert.True(snapshot.ConsoleConnected);
        Assert.Contains(snapshot.Console, line =>
            line.Stream == "ChunkPilot" && line.Text.EndsWith(" normal nogui", StringComparison.OrdinalIgnoreCase));
        Assert.True((await server.StopAsync()).Success);
    }

    [Fact(Timeout = 30_000)]
    public async Task High_volume_console_is_bounded_and_remains_responsive()
    {
        await using var server = CreateManaged("high-volume");
        Assert.True((await server.StartAsync()).Success);
        var snapshot = server.Snapshot(2_000);
        Assert.InRange(snapshot.Console.Count, 1, 2_000);
        Assert.Contains(snapshot.Console, line => line.Text.Contains("Done (0.123s)", StringComparison.Ordinal));
        Assert.True((await server.StopAsync()).Success);
    }

    [Fact(Timeout = 30_000)]
    public async Task Concurrent_console_streams_are_fully_saved_in_the_daily_log()
    {
        Guid serverId;
        await using (var server = CreateManaged("mixed-volume"))
        {
            serverId = server.Definition.Id;
            Assert.True((await server.StartAsync()).Success);
            Assert.Empty(server.Snapshot(0).Console);
            Assert.True((await server.StopAsync()).Success);
        }

        var lines = Directory.EnumerateFiles(Path.Combine(paths.Logs, "Console"), $"{serverId:N}-*.log")
            .OrderBy(path => path).SelectMany(File.ReadLines).ToArray();
        Assert.Equal(Enumerable.Range(0, 500).Select(i => $"[stdout] output {i}"),
            lines.Where(line => line.Contains("[stdout] output ")).Select(line => line[line.IndexOf('[')..]));
        Assert.Equal(Enumerable.Range(0, 500).Select(i => $"[stderr] warning {i}"),
            lines.Where(line => line.Contains("[stderr] warning ")).Select(line => line[line.IndexOf('[')..]));
        Assert.Contains(lines, line => line.Contains("Stopping server"));
    }

    [Fact(Timeout = 20_000)]
    public async Task Manual_stop_cancels_a_pending_crash_restart()
    {
        var definition = Definition("crash") with
        {
            CrashRestartEnabled = true,
            // Keep the crashed state observable after StartAsync returns. A one-second delay races
            // the readiness/status work and can restart before this test begins its state wait.
            CrashRestartDelaySeconds = 10,
            CrashRestartLimit = 3
        };
        await using var server = new ManagedServer(definition, new ProcessStatisticsProvider(),
            new MinecraftStatusClient(), store, paths, loggerFactory.CreateLogger<ManagedServer>());
        Assert.True((await server.StartAsync()).Success);
        await WaitForStateAsync(server, ServerState.Crashed, timeoutSeconds: 12);
        var analysisDeadline = DateTimeOffset.UtcNow.AddSeconds(5);
        while (server.Snapshot().LastCrashAnalysis is null && DateTimeOffset.UtcNow < analysisDeadline)
            await Task.Delay(50);
        var crashed = server.Snapshot();
        Assert.True(crashed.LastStartReachedReadiness);
        Assert.NotNull(crashed.LastCrashAnalysis);
        Assert.Equal(9, crashed.LastCrashAnalysis.ExitCode);
        Assert.Equal(CrashConfidence.Unknown, crashed.LastCrashAnalysis.Confidence);
        var persisted = await store.GetLatestCrashAnalysisAsync(server.Definition.Id);
        Assert.Equal(crashed.LastCrashAnalysis.ReportId, persisted?.ReportId);
        Assert.True((await server.StopAsync(saveFirst: false)).Success);
        await Task.Delay(2_500);
        Assert.Equal(ServerState.Stopped, server.State);
        Assert.Single(server.Snapshot(1_000).Console, line =>
            line.Text.Contains("Starting fake Minecraft server", StringComparison.Ordinal));
    }

    [Fact(Timeout = 30_000)]
    public async Task World_export_uses_save_off_flush_and_save_on_order()
    {
        await using var server = CreateManaged("normal");
        var worldPath = Path.Combine(server.Definition.RootPath, "world");
        Directory.CreateDirectory(worldPath);
        await File.WriteAllTextAsync(Path.Combine(worldPath, "level.dat"), "fixture");
        await File.WriteAllTextAsync(Path.Combine(server.Definition.RootPath, "server.properties"), "level-name=world\r\n");
        Assert.True((await server.StartAsync()).Success);
        var manager = new WorldManager(paths, new SafeFileService(paths));
        var world = Assert.Single(manager.List(server.Definition));
        var destination = Path.Combine(root, "exports");
        _ = await server.RunExclusiveDataOperationAsync("exporting a world", requireStopped: false,
            saveIfRunning: true, freezeWorldSaving: true,
            token => manager.ExportAsync(server.Definition, world, destination, token));
        await Task.Delay(100);
        var lines = server.Snapshot(1_000).Console.Select(line => line.Text).ToArray();
        var saveOff = Array.FindIndex(lines, line => line.Contains("> save-off", StringComparison.Ordinal));
        var flush = Array.FindIndex(lines, line => line.Contains("> save-all flush", StringComparison.Ordinal));
        var saveOn = Array.FindIndex(lines, line => line.Contains("> save-on", StringComparison.Ordinal));
        Assert.True(saveOff >= 0 && flush > saveOff && saveOn > flush,
            $"Observed save-off={saveOff}, flush={flush}, save-on={saveOn}");
        Assert.True((await server.StopAsync()).Success);
    }

    [Fact(Timeout = 30_000)]
    public async Task Whitelist_changes_use_live_console_commands()
    {
        await using var server = CreateManaged("normal");
        Assert.True((await server.StartAsync()).Success);
        var add = await server.SendCommandAsync(WhitelistService.AddCommand("FixturePlayer"));
        var remove = await server.SendCommandAsync(WhitelistService.RemoveCommand("FixturePlayer"));
        Assert.True(add.Success);
        Assert.True(remove.Success);
        await Task.Delay(100);
        var lines = server.Snapshot(500).Console.Select(line => line.Text).ToArray();
        Assert.Contains(lines, line => line.Contains("> whitelist add FixturePlayer", StringComparison.Ordinal));
        Assert.Contains(lines, line => line.Contains("> whitelist remove FixturePlayer", StringComparison.Ordinal));
        Assert.True((await server.StopAsync()).Success);
    }

    [Fact(Timeout = 30_000)]
    public async Task Stopped_gamerules_are_applied_after_next_readiness()
    {
        await using var server = CreateManaged("normal");
        await store.SetSettingAsync(
            $"pending-gamerules:{server.Definition.Id:D}",
            """{"keepInventory":"true","playersSleepingPercentage":"50"}""");
        Assert.True((await server.StartAsync()).Success);
        await Task.Delay(100);
        var lines = server.Snapshot(500).Console.Select(line => line.Text).ToArray();
        Assert.Contains(lines, line => line.Contains("> gamerule keepInventory true", StringComparison.Ordinal));
        Assert.Contains(lines, line => line.Contains("> gamerule playersSleepingPercentage 50", StringComparison.Ordinal));
        Assert.Equal("", await store.GetSettingAsync($"pending-gamerules:{server.Definition.Id:D}"));
        Assert.True((await server.StopAsync()).Success);
    }

    [Fact(Timeout = 30_000)]
    public async Task Stopped_access_write_finishes_before_a_concurrent_start()
    {
        var definition = Definition("normal") with { Ecosystem = ServerEcosystem.NeoForge, MinecraftVersion = "1.21.1" };
        var playerId = Guid.NewGuid();
        await File.WriteAllTextAsync(Path.Combine(definition.RootPath, "usercache.json"),
            System.Text.Json.JsonSerializer.Serialize(new[]
            {
                new { uuid = playerId, name = "FixturePlayer", expiresOn = "2099-01-01 00:00:00 +0000" }
            }));
        var locks = new CanonicalPathLockManager();
        var files = new SafeFileService(paths, locks);
        await using var server = new ManagedServer(definition, new ProcessStatisticsProvider(), new MinecraftStatusClient(),
            store, paths, loggerFactory.CreateLogger<ManagedServer>());
        await using var heldFile = await locks.AcquireAsync(Path.Combine(definition.RootPath, "whitelist.json"));
        var moderation = server.ModeratePlayerAsync(PlayerModerationAction.AddToWhitelist, "FixturePlayer", offlineFiles: files);
        var start = server.StartAsync();
        await Task.Delay(100);
        Assert.False(moderation.IsCompleted);
        Assert.False(start.IsCompleted);
        Assert.Null(server.RootProcessId);
        await heldFile.DisposeAsync();
        var written = await moderation;
        Assert.True(written.Success, written.Message);
        Assert.True((await start).Success);
        var whitelist = await new WhitelistService(files).ReadAsync(definition);
        Assert.Equal(playerId, Assert.Single(whitelist).Uuid);
        Assert.True((await server.StopAsync()).Success);
    }

    [Fact(Timeout = 15_000)]
    public async Task Stopped_access_refuses_a_foreign_loopback_listener()
    {
        var definition = Definition("normal") with { Ecosystem = ServerEcosystem.NeoForge, MinecraftVersion = "1.21.1" };
        await using var server = new ManagedServer(definition, new ProcessStatisticsProvider(), new MinecraftStatusClient(),
            store, paths, loggerFactory.CreateLogger<ManagedServer>());
        using var listener = new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback, definition.Port);
        listener.Start();
        var result = await server.ModeratePlayerAsync(PlayerModerationAction.AddToWhitelist, "FixturePlayer",
            offlineFiles: new SafeFileService(paths));
        Assert.False(result.Success);
        Assert.Contains("port is still in use", result.Message);
        Assert.False(File.Exists(Path.Combine(definition.RootPath, "whitelist.json")));
        listener.Stop();
    }

    [Fact(Timeout = 30_000)]
    public async Task Startup_progress_survives_snapshots_and_restart_uses_a_new_attempt()
    {
        await using var server = CreateManaged("normal");
        Assert.Null(server.Snapshot(0).StartupProgress);
        Assert.True((await server.StartAsync()).Success);
        var first = Assert.IsType<ServerStartupProgress>(server.Snapshot(0).StartupProgress);
        Assert.Equal(ServerStartupStage.Ready, first.Stage);
        Assert.False(first.IsActive);
        Assert.Equal(server.Definition.Id, first.ServerId);
        Assert.Equal(server.RootProcessId, first.ProcessId);
        Assert.Equal(first, server.Snapshot(0).StartupProgress);
        Assert.True((await server.RestartAsync()).Success);
        var second = Assert.IsType<ServerStartupProgress>(server.Snapshot(0).StartupProgress);
        Assert.NotEqual(first.AttemptId, second.AttemptId);
        Assert.Equal(ServerStartupStage.Ready, second.Stage);
        Assert.True((await server.StopAsync()).Success);
    }

    [Fact(Timeout = 20_000)]
    public async Task Cancelled_start_progress_never_claims_readiness()
    {
        await using var server = CreateManaged("no-readiness");
        using var cancellation = new CancellationTokenSource();
        var start = server.StartAsync(cancellationToken: cancellation.Token);
        var deadline = DateTimeOffset.UtcNow.AddSeconds(5);
        while (server.RootProcessId is null && DateTimeOffset.UtcNow < deadline)
            await Task.Delay(25);
        Assert.NotNull(server.RootProcessId);
        var waiting = Assert.IsType<ServerStartupProgress>(server.Snapshot(0).StartupProgress);
        Assert.True(waiting.IsActive);
        Assert.NotEqual(ServerStartupStage.Ready, waiting.Stage);
        cancellation.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => start);
        Assert.Equal(ServerStartupStage.Cancelled, server.Snapshot(0).StartupProgress?.Stage);
        Assert.False(server.Snapshot(0).LastStartReachedReadiness);
        Assert.True((await server.StopAsync(saveFirst: false)).Success);
    }

    [Fact(Timeout = 30_000)]
    public async Task Cancelled_restartable_mutation_does_not_launch_a_new_process()
    {
        await using var server = CreateManaged("normal");
        Assert.True((await server.StartAsync()).Success);
        using var cancellation = new CancellationTokenSource();
        var rollbackCount = 0;
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => server.RunExclusiveRestartableDataOperationAsync(
            "testing cancelled fixture change", true,
            _ => { cancellation.Cancel(); return Task.FromResult("fixture change"); },
            (_, _) => { rollbackCount++; return Task.CompletedTask; }, cancellation.Token));
        Assert.Equal(1, rollbackCount);
        Assert.Equal(ServerState.Stopped, server.State);
        Assert.Null(server.RootProcessId);
        Assert.Single(server.Snapshot(1_000).Console, line => line.Text.Contains("Starting fake Minecraft server", StringComparison.Ordinal));
    }

    [Fact(Timeout = 25_000)]
    public async Task Slow_server_readiness_after_initial_deadline_updates_the_same_attempt()
    {
        var definition = Definition("delayed-readiness") with { StartupTimeoutSeconds = 5 };
        await using var server = new ManagedServer(definition, new ProcessStatisticsProvider(), new MinecraftStatusClient(),
            store, paths, loggerFactory.CreateLogger<ManagedServer>());
        Assert.False((await server.StartAsync()).Success);
        Assert.Equal(ServerState.Unresponsive, server.State);
        var attempt = server.Snapshot(0).StartupProgress!.AttemptId;
        await WaitForStateAsync(server, ServerState.Running);
        Assert.True(server.Snapshot(0).LastStartReachedReadiness);
        Assert.Equal(attempt, server.Snapshot(0).StartupProgress!.AttemptId);
        Assert.Equal(ServerStartupStage.Ready, server.Snapshot(0).StartupProgress!.Stage);
        Assert.Empty(server.Snapshot(0).LastError);
        Assert.True((await server.StopAsync()).Success);
    }

    [Fact(Timeout = 25_000)]
    public async Task Manual_stop_before_late_readiness_never_promotes_or_restarts()
    {
        var definition = Definition("delayed-readiness") with { StartupTimeoutSeconds = 5 };
        await using var server = new ManagedServer(definition, new ProcessStatisticsProvider(), new MinecraftStatusClient(),
            store, paths, loggerFactory.CreateLogger<ManagedServer>());
        Assert.False((await server.StartAsync()).Success);
        Assert.True((await server.StopAsync(saveFirst: false)).Success);
        await Task.Delay(100);
        Assert.Equal(ServerState.Stopped, server.State);
        Assert.False(server.Snapshot(0).LastStartReachedReadiness);
        Assert.NotEqual(ServerStartupStage.Ready, server.Snapshot(0).StartupProgress!.Stage);
        Assert.Single(server.Snapshot(1_000).Console, line => line.Text.Contains("Starting fake Minecraft server", StringComparison.Ordinal));
    }

    [Theory(Timeout = 25_000)]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Exited_root_does_not_make_stop_or_force_claim_a_held_port_is_clean(bool force)
    {
        await using var server = CreateManaged("immediate-crash");
        Assert.False((await server.StartAsync()).Success);
        using var listener = new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback, server.Definition.Port);
        listener.Start();
        try
        {
            var stopped = force ? await server.ForceTerminateAsync() : await server.StopAsync(saveFirst: false);
            Assert.False(stopped.Success);
            Assert.Contains("cleanup", stopped.Message);
            Assert.True(IsPortListening(server.Definition.Port));
        }
        finally { listener.Stop(); }
        Assert.True((await server.StopAsync(saveFirst: false)).Success);
    }

    [Fact(Timeout = 25_000)]
    public async Task Crash_analysis_ignores_older_reports_and_records_the_current_heap_limit()
    {
        await using var server = CreateManaged("heap-crash");
        var directory = Directory.CreateDirectory(Path.Combine(server.Definition.RootPath, "crash-reports"));
        var stale = Path.Combine(directory.FullName, "previous.txt");
        await File.WriteAllTextAsync(stale, "No space left on device");
        File.SetLastWriteTimeUtc(stale, DateTime.UtcNow.AddHours(-1));
        Assert.False((await server.StartAsync()).Success);
        var deadline = DateTime.UtcNow.AddSeconds(5);
        while (server.Snapshot().LastCrashAnalysis is null && DateTime.UtcNow < deadline)
            await Task.Delay(50);
        var report = Assert.IsType<CrashAnalysisReport>(server.Snapshot().LastCrashAnalysis);
        Assert.Equal("java.memory", report.Code);
        Assert.Equal(server.Definition.MaximumRamMb, report.HeapLimitMbAtCrash);
        Assert.DoesNotContain(report.Evidence, entry => entry.Source == "Crash report");
        Assert.Equal(report.ReportId, (await store.GetLatestCrashAnalysisAsync(server.Definition.Id))?.ReportId);
    }

    [Fact(Timeout = 25_000)]
    public async Task Running_server_scan_does_not_flag_its_own_port_or_commented_eula()
    {
        var port = TestPortAllocator.Reserve();
        using var listener = new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback, port);
        listener.Start();
        var definition = Definition("normal") with { Port = port };
        var service = new DiagnosticsService(paths, new JarInventoryService(new SafeFileService(paths), paths));
        await File.WriteAllTextAsync(Path.Combine(definition.RootPath, "eula.txt"), "# eula=false\neula=true");
        var running = new ServerSnapshot { Definition = definition, State = ServerState.Running, StartedAt = DateTimeOffset.Now };
        var report = await service.AnalyzeAsync(running);
        Assert.DoesNotContain(report, finding => finding.Code is "port.conflict" or "eula.rejected");
        await File.WriteAllTextAsync(Path.Combine(definition.RootPath, "eula.txt"), "eula = false");
        var stopped = await service.AnalyzeAsync(running with { State = ServerState.Stopped });
        Assert.Contains(stopped, finding => finding.Code == "port.conflict");
        Assert.Contains(stopped, finding => finding.Code == "eula.rejected");
    }

    private ManagedServer CreateManaged(string mode, int saveTimeoutSeconds = 5, int shutdownTimeoutSeconds = 5)
    {
        var definition = Definition(mode) with
        {
            SaveTimeoutSeconds = saveTimeoutSeconds,
            ShutdownTimeoutSeconds = shutdownTimeoutSeconds
        };
        return new ManagedServer(definition, new ProcessStatisticsProvider(), new MinecraftStatusClient(),
            store, paths, loggerFactory.CreateLogger<ManagedServer>(), consoleCapacity: 2_000);
    }

    private ServerDefinition Definition(string mode)
    {
        var serverRoot = Path.Combine(root, "servers", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(serverRoot);
        return new ServerDefinition
        {
            Name = $"Fake {mode}",
            RootPath = serverRoot,
            Executable = DotnetPath(),
            Arguments = $"{CommandLineQuoter.QuoteWindowsArgument(FakeServerDll())} {mode}",
            WorkingDirectory = serverRoot,
            ReadinessPattern = @"Done \(.+?\)!|For help, type",
            StartupTimeoutSeconds = 10,
            ShutdownTimeoutSeconds = 5,
            SaveTimeoutSeconds = 5,
            Port = GetFreePort()
        };
    }

    private static string RepositoryRoot()
    {
        var current = new DirectoryInfo(AppContext.BaseDirectory);
        while (current is not null && !File.Exists(Path.Combine(current.FullName, "ChunkPilot.sln")))
            current = current.Parent;
        return current?.FullName ?? throw new DirectoryNotFoundException("Could not locate ChunkPilot repository root.");
    }

    private static string DotnetPath() => IntegrationTestRuntime.DotnetPath(RepositoryRoot());

    private static string FakeServerDll() =>
        Path.Combine(RepositoryRoot(), "tests", "ChunkPilot.FakeServer", "bin", "Release", "net10.0", "ChunkPilot.FakeServer.dll");

    private static int GetFreePort()
    {
        var listener = new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback, 0);
        listener.Start();
        var port = ((System.Net.IPEndPoint)listener.LocalEndpoint).Port;
        listener.Stop();
        return port;
    }

    private static bool IsPortListening(int port) =>
        System.Net.NetworkInformation.IPGlobalProperties.GetIPGlobalProperties()
            .GetActiveTcpListeners()
            .Any(endpoint => endpoint.Port == port);

    private static async Task WaitForStateAsync(
        ManagedServer server,
        ServerState expected,
        int timeoutSeconds = 5)
    {
        var deadline = DateTimeOffset.UtcNow.AddSeconds(timeoutSeconds);
        while (DateTimeOffset.UtcNow < deadline)
        {
            if (server.State == expected)
                return;
            await Task.Delay(50);
        }
        Assert.Equal(expected, server.State);
    }

    public async Task DisposeAsync()
    {
        await store.DisposeAsync();
        loggerFactory.Dispose();
        if (Directory.Exists(root))
            Directory.Delete(root, recursive: true);
    }
}
