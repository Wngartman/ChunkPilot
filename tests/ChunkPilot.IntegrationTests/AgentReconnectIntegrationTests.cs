using System.Diagnostics;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using ChunkPilot.Core;
using ChunkPilot.Infrastructure;

namespace ChunkPilot.IntegrationTests;

[Collection("Agent pipe")]
public sealed class AgentReconnectIntegrationTests
{
    [Fact(Timeout = 60_000)]
    public async Task Managed_java_heap_failure_repair_is_confirmed_once_and_persists_to_next_launch()
    {
        // Opt in with an absolute path to a local JDK supporting single-file source launch.
        var java = Environment.GetEnvironmentVariable("CHUNKPILOT_QA_JAVA");
        if (string.IsNullOrWhiteSpace(java)) return;
        Assert.True(Path.IsPathFullyQualified(java) && File.Exists(java));
        var root = Path.Combine(Path.GetTempPath(), "ChunkPilot-heap-test-" + Guid.NewGuid().ToString("N"));
        var instanceId = Guid.NewGuid().ToString("N");
        var pipeName = ChunkPilotConstants.PipeNameFor(instanceId);
        var definition = (await CreateStoredFakeServerAsync(root, "normal", TestPortAllocator.Reserve())) with
        {
            IsManaged = true, Executable = java, Arguments = "-Xms512M -Xmx512M HeapTrial.java",
            MinimumRamMb = 512, MaximumRamMb = 512, StartupTimeoutSeconds = 18
        };
        await File.WriteAllTextAsync(Path.Combine(definition.RootPath, "HeapTrial.java"), """
            class HeapTrial {
                static byte[] data;
                public static void main(String[] args) throws Exception {
                    data = new byte[600 * 1024 * 1024];
                    System.out.println("Done (1.0s)! Heap trial ready");
                    var input = new java.io.BufferedReader(new java.io.InputStreamReader(System.in));
                    for (String line; (line = input.readLine()) != null;) {
                        if (line.startsWith("save")) System.out.println("Saved the game");
                        if (line.equals("stop")) return;
                    }
                }
            }
            """);
        await using (var store = new ChunkPilotStore(new AppDataPaths(root)))
        {
            await store.InitializeAsync();
            await store.UpsertServerAsync(definition);
        }
        using var agent = StartAgent(root, instanceId);
        try
        {
            await WaitForAgentAsync(pipeName);
            var session = await RegisterCurrentUiAsync(pipeName);
            var start = AuthorizedServerRequest(definition.Id, session, PublicConnectivityOperation.StartServer);
            Assert.False((await SendAsync<OperationResult>(pipeName, "Start", start)).Success);
            var deadline = DateTimeOffset.UtcNow.AddSeconds(5);
            DashboardSnapshot dashboard;
            ServerSnapshot stopped;
            do
            {
                await Task.Delay(100);
                dashboard = await SendAsync<DashboardSnapshot>(pipeName, "Dashboard");
                stopped = Assert.Single(dashboard.Servers);
            } while (stopped.LastCrashAnalysis is null && DateTimeOffset.UtcNow < deadline);
            Assert.Equal("java.memory", stopped.LastCrashAnalysis?.Code);
            var offer = Assert.IsType<CrashMemoryOffer>(CrashMemoryAdvice.Recommend(stopped, dashboard.Host, 0));
            var request = new RamUpdateRequest(definition.Id, 512, offer.ProposedMb, offer.ReportId, offer.CurrentMb);
            await Assert.ThrowsAsync<InvalidOperationException>(() =>
                SendAsync<OperationResult>(pipeName, "UpdateRam", request with { CrashReportId = Guid.NewGuid() }));
            Assert.True((await SendAsync<OperationResult>(pipeName, "UpdateRam", request)).Success);
            await Assert.ThrowsAsync<InvalidOperationException>(() => SendAsync<OperationResult>(pipeName, "UpdateRam", request));
            var saved = Assert.Single((await SendAsync<DashboardSnapshot>(pipeName, "Dashboard")).Servers);
            Assert.Equal(ServerState.Crashed, saved.State);
            Assert.Equal("-Xms512M -Xmx1024M HeapTrial.java", saved.Definition.Arguments);
            var started = await SendAsync<OperationResult>(pipeName, "Start", start);
            Assert.True(started.Success, started.Message);
            var active = Assert.Single((await SendAsync<DashboardSnapshot>(pipeName, "Dashboard")).Servers);
            Assert.Null(active.LastCrashAnalysis);
            Assert.Equal(ServerState.Running, active.State);
            Assert.True((await SendAsync<OperationResult>(pipeName, "Stop", AuthorizedStopRequest(definition.Id, session))).Success);
            Assert.True((await SendAsync<OperationResult>(pipeName, "ShutdownAgent")).Success);
            await agent.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(10));
        }
        finally
        {
            if (!agent.HasExited)
            {
                agent.Kill(entireProcessTree: true);
                await agent.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(10));
            }
            await DeleteFixtureRootAsync(root);
        }
    }

    [Fact(Timeout = 30_000)]
    public async Task Raw_pipe_cannot_remove_or_probe_the_CurseForge_credential()
    {
        var root = Path.Combine(Path.GetTempPath(),
            "ChunkPilot-curseforge-pipe-auth-" + Guid.NewGuid().ToString("N"));
        var instanceId = Guid.NewGuid().ToString("N");
        var pipeName = ChunkPilotConstants.PipeNameFor(instanceId);
        Directory.CreateDirectory(root);

        using var agent = StartAgent(root, instanceId);
        try
        {
            await WaitForAgentAsync(pipeName);
            var removal = await SendRawAsync(pipeName, JsonSerializer.Serialize(new AgentRequest
            {
                Operation = "RemoveCurseForgeApiKey",
                Payload = JsonSerializer.SerializeToElement(new { }, ProtocolJson.Options)
            }, ProtocolJson.Options));
            Assert.False(removal.Success);
            Assert.Contains("unknown agent operation", removal.Error, StringComparison.OrdinalIgnoreCase);

            var probe = await SendRawAsync(pipeName, JsonSerializer.Serialize(new AgentRequest
            {
                Operation = "HasCurseForgeApiKey",
                Payload = JsonSerializer.SerializeToElement(new UiSessionCredential(), ProtocolJson.Options)
            }, ProtocolJson.Options));
            Assert.False(probe.Success);
            Assert.Contains("UI session capability", probe.Error, StringComparison.OrdinalIgnoreCase);

            var access = await SendRawAsync(pipeName, JsonSerializer.Serialize(new AgentRequest
            {
                Operation = "GetCurseForgeAccess",
                Payload = JsonSerializer.SerializeToElement(new UiSessionCredential(), ProtocolJson.Options)
            }, ProtocolJson.Options));
            Assert.False(access.Success);
            Assert.Contains("UI session capability", access.Error, StringComparison.OrdinalIgnoreCase);

            Assert.True((await SendAsync<OperationResult>(pipeName, "Ping")).Success);
            Assert.True((await SendAsync<OperationResult>(pipeName, "ShutdownAgent")).Success);
            await agent.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(10));
        }
        finally
        {
            if (!agent.HasExited)
            {
                agent.Kill(entireProcessTree: true);
                await agent.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(10));
            }
            await DeleteFixtureRootAsync(root);
        }
    }

    [Fact(Timeout = 30_000)]
    public async Task Agent_pipe_rejects_an_oversized_request_and_remains_responsive()
    {
        var root = Path.Combine(Path.GetTempPath(), "ChunkPilot-pipe-size-" + Guid.NewGuid().ToString("N"));
        var instanceId = Guid.NewGuid().ToString("N");
        var pipeName = ChunkPilotConstants.PipeNameFor(instanceId);
        Directory.CreateDirectory(root);

        using var agent = StartAgent(root, instanceId);
        try
        {
            await WaitForAgentAsync(pipeName);
            var request = new AgentRequest
            {
                Operation = "Ping",
                Payload = JsonSerializer.SerializeToElement(
                    new { padding = new string('x', 300 * 1024) }, ProtocolJson.Options)
            };

            var response = await SendRawAsync(pipeName, JsonSerializer.Serialize(request, ProtocolJson.Options));

            Assert.False(response.Success);
            Assert.Contains("limit", response.Error, StringComparison.OrdinalIgnoreCase);
            Assert.True((await SendAsync<OperationResult>(pipeName, "Ping")).Success);
            Assert.True((await SendAsync<OperationResult>(pipeName, "ShutdownAgent")).Success);
            await agent.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(10));
        }
        finally
        {
            if (!agent.HasExited)
            {
                agent.Kill(entireProcessTree: true);
                await agent.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(10));
            }
            await DeleteFixtureRootAsync(root);
        }
    }

    [Fact(Timeout = 30_000)]
    public async Task Agent_pipe_bounds_clients_that_connect_without_sending_a_request()
    {
        var root = Path.Combine(Path.GetTempPath(), "ChunkPilot-pipe-clients-" + Guid.NewGuid().ToString("N"));
        var instanceId = Guid.NewGuid().ToString("N");
        var pipeName = ChunkPilotConstants.PipeNameFor(instanceId);
        var clients = new List<NamedPipeClientStream>();
        Directory.CreateDirectory(root);

        using var agent = StartAgent(root, instanceId);
        try
        {
            await WaitForAgentAsync(pipeName);
            for (var index = 0; index < 16; index++)
            {
                var client = NewPipeClient(pipeName);
                await client.ConnectAsync(1_000);
                clients.Add(client);
            }

            using var overflow = NewPipeClient(pipeName);
            await Assert.ThrowsAsync<TimeoutException>(() => overflow.ConnectAsync(300));

            foreach (var client in clients)
                client.Dispose();
            clients.Clear();
            await WaitForAgentAsync(pipeName);
            Assert.True((await SendAsync<OperationResult>(pipeName, "ShutdownAgent")).Success);
            await agent.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(10));
        }
        finally
        {
            foreach (var client in clients)
                client.Dispose();
            if (!agent.HasExited)
            {
                agent.Kill(entireProcessTree: true);
                await agent.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(10));
            }
            await DeleteFixtureRootAsync(root);
        }
    }

    [Fact(Timeout = 30_000)]
    public async Task Agent_start_does_not_restore_stale_previous_running_state_without_autostart_policy()
    {
        var root = Path.Combine(Path.GetTempPath(), "ChunkPilot-no-stale-restore-" + Guid.NewGuid().ToString("N"));
        var instanceId = Guid.NewGuid().ToString("N");
        var pipeName = ChunkPilotConstants.PipeNameFor(instanceId);
        var port = TestPortAllocator.Reserve();
        var definition = await CreateStoredFakeServerAsync(root, "normal", port);
        await using (var store = new ChunkPilotStore(new AppDataPaths(root)))
        {
            await store.InitializeAsync();
            await store.SetRunningStateAsync(definition.Id, AutostartMode.RestorePreviousRunningState,
                wasRunning: true, LifecycleIntentKind.CrashRecovery);
        }

        using var agent = StartAgent(root, instanceId);
        try
        {
            await WaitForAgentAsync(pipeName);
            await Task.Delay(750);
            var server = Assert.Single((await SendAsync<DashboardSnapshot>(pipeName, "Dashboard")).Servers);
            Assert.Equal(ServerState.Stopped, server.State);
            Assert.False(IsPortListening(port));
            Assert.True((await SendAsync<OperationResult>(pipeName, "ShutdownAgent")).Success);
            await agent.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(10));
        }
        finally
        {
            if (!agent.HasExited)
            {
                agent.Kill(entireProcessTree: true);
                await agent.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(10));
            }
            await DeleteFixtureRootAsync(root);
        }
    }

    [Fact(Timeout = 30_000)]
    public async Task Explicit_autostart_policy_starts_the_server_on_agent_start()
    {
        var root = Path.Combine(Path.GetTempPath(), "ChunkPilot-explicit-autostart-" + Guid.NewGuid().ToString("N"));
        var instanceId = Guid.NewGuid().ToString("N");
        var pipeName = ChunkPilotConstants.PipeNameFor(instanceId);
        var port = TestPortAllocator.Reserve();
        var definition = (await CreateStoredFakeServerAsync(root, "normal", port)) with { AutoStart = true };
        await using (var store = new ChunkPilotStore(new AppDataPaths(root)))
        {
            await store.InitializeAsync();
            await store.UpsertServerAsync(definition);
        }

        using var agent = StartAgent(root, instanceId);
        try
        {
            await WaitForAgentAsync(pipeName);
            var deadline = DateTimeOffset.UtcNow.AddSeconds(10);
            ServerSnapshot? server = null;
            while (DateTimeOffset.UtcNow < deadline)
            {
                server = Assert.Single((await SendAsync<DashboardSnapshot>(pipeName, "Dashboard")).Servers);
                if (server.State == ServerState.Running)
                    break;
                await Task.Delay(100);
            }
            Assert.Equal(ServerState.Running, server?.State);
            Assert.True(IsPortListening(port));
            var session = await RegisterCurrentUiAsync(pipeName);
            var stop = await SendAsync<OperationResult>(pipeName, "Stop",
                AuthorizedStopRequest(definition.Id, session));
            Assert.True(stop.Success, stop.Message);
            Assert.True((await SendAsync<OperationResult>(pipeName, "ShutdownAgent")).Success);
            await agent.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(10));
        }
        finally
        {
            if (!agent.HasExited)
            {
                agent.Kill(entireProcessTree: true);
                await agent.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(10));
            }
            await DeleteFixtureRootAsync(root);
        }
    }

    [Fact(Timeout = 40_000)]
    public async Task Explicit_due_start_schedule_authorizes_startup_after_agent_launch()
    {
        var root = Path.Combine(Path.GetTempPath(), "ChunkPilot-explicit-scheduled-start-" + Guid.NewGuid().ToString("N"));
        var instanceId = Guid.NewGuid().ToString("N");
        var pipeName = ChunkPilotConstants.PipeNameFor(instanceId);
        var port = TestPortAllocator.Reserve();
        var definition = await CreateStoredFakeServerAsync(root, "normal", port);
        await using (var store = new ChunkPilotStore(new AppDataPaths(root)))
        {
            await store.InitializeAsync();
            await store.UpsertScheduleAsync(new ScheduleEntry
            {
                ServerId = definition.Id,
                Name = "Explicit fixture start",
                Action = ScheduledAction.Start,
                Kind = ScheduleKind.OneTime,
                OneTimeAt = DateTimeOffset.Now.AddSeconds(1),
                Enabled = true
            });
        }

        using var agent = StartAgent(root, instanceId);
        try
        {
            await WaitForAgentAsync(pipeName);
            var deadline = DateTimeOffset.UtcNow.AddSeconds(22);
            ServerSnapshot? server = null;
            while (DateTimeOffset.UtcNow < deadline)
            {
                server = Assert.Single((await SendAsync<DashboardSnapshot>(pipeName, "Dashboard")).Servers);
                if (server.State == ServerState.Running)
                    break;
                await Task.Delay(250);
            }
            Assert.Equal(ServerState.Running, server?.State);
            Assert.True(IsPortListening(port));

            var session = await RegisterCurrentUiAsync(pipeName);
            Assert.True((await SendAsync<OperationResult>(pipeName, "Stop",
                AuthorizedStopRequest(definition.Id, session))).Success);
            Assert.True((await SendAsync<OperationResult>(pipeName, "ShutdownAgent")).Success);
            await agent.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(10));
        }
        finally
        {
            if (!agent.HasExited)
            {
                agent.Kill(entireProcessTree: true);
                await agent.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(10));
            }
            await DeleteFixtureRootAsync(root);
        }
    }

    [Fact(Timeout = 45_000)]
    public async Task Manual_stop_preempts_a_start_waiting_for_readiness()
    {
        var root = Path.Combine(Path.GetTempPath(), "ChunkPilot-stop-startup-" + Guid.NewGuid().ToString("N"));
        var instanceId = Guid.NewGuid().ToString("N");
        var pipeName = ChunkPilotConstants.PipeNameFor(instanceId);
        var definition = await CreateStoredFakeServerAsync(root, "no-readiness", TestPortAllocator.Reserve());
        using var agent = StartAgent(root, instanceId);
        try
        {
            await WaitForAgentAsync(pipeName);
            var session = await RegisterCurrentUiAsync(pipeName);
            var start = SendAsync<OperationResult>(pipeName, "Start",
                AuthorizedServerRequest(definition.Id, session, PublicConnectivityOperation.StartServer));

            await using var store = new ChunkPilotStore(new AppDataPaths(root));
            await store.InitializeAsync();
            ProcessIdentity? startedIdentity = null;
            var identityDeadline = DateTimeOffset.UtcNow.AddSeconds(10);
            while (DateTimeOffset.UtcNow < identityDeadline)
            {
                startedIdentity = await store.GetProcessIdentityAsync(definition.Id);
                if (startedIdentity is not null)
                    break;
                await Task.Delay(50);
            }
            Assert.NotNull(startedIdentity);
            var starting = Assert.Single((await SendAsync<DashboardSnapshot>(pipeName, "Dashboard")).Servers);
            Assert.Equal(ServerState.Starting, starting.State);

            var timer = Stopwatch.StartNew();
            var stop = await SendAsync<OperationResult>(pipeName, "Stop",
                    AuthorizedStopRequest(definition.Id, session))
                .WaitAsync(TimeSpan.FromSeconds(12));
            timer.Stop();

            Assert.True(stop.Success, stop.Message);
            Assert.True(timer.Elapsed < TimeSpan.FromSeconds(11),
                $"Stop exceeded the bounded operation-takeover contract: {timer.Elapsed}.");
            var server = Assert.Single((await SendAsync<DashboardSnapshot>(pipeName, "Dashboard")).Servers);
            Assert.Equal(ServerState.Stopped, server.State);
            await Assert.ThrowsAnyAsync<Exception>(async () => await start);
            Assert.True((await SendAsync<OperationResult>(pipeName, "ShutdownAgent")).Success);
            await agent.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(10));
        }
        finally
        {
            if (!agent.HasExited)
            {
                agent.Kill(entireProcessTree: true);
                await agent.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(10));
            }
            await DeleteFixtureRootAsync(root);
        }
    }

    [Fact(Timeout = 30_000)]
    public async Task A_new_App_connection_reconciles_authoritative_state_while_stop_is_in_progress()
    {
        var root = Path.Combine(Path.GetTempPath(), "ChunkPilot-reconnect-stop-" + Guid.NewGuid().ToString("N"));
        var instanceId = Guid.NewGuid().ToString("N");
        var pipeName = ChunkPilotConstants.PipeNameFor(instanceId);
        var definition = await CreateStoredFakeServerAsync(root, "slow-stop", TestPortAllocator.Reserve());
        using var agent = StartAgent(root, instanceId);
        try
        {
            await WaitForAgentAsync(pipeName);
            var session = await RegisterCurrentUiAsync(pipeName);
            Assert.True((await SendAsync<OperationResult>(pipeName, "Start",
                AuthorizedServerRequest(definition.Id, session, PublicConnectivityOperation.StartServer))).Success);

            var stop = SendAsync<OperationResult>(pipeName, "Stop", AuthorizedStopRequest(definition.Id, session));
            var deadline = DateTimeOffset.UtcNow.AddSeconds(5);
            ServerSnapshot? duringStop = null;
            while (DateTimeOffset.UtcNow < deadline)
            {
                duringStop = Assert.Single((await SendAsync<DashboardSnapshot>(pipeName, "Dashboard")).Servers);
                if (duringStop.State == ServerState.Stopping)
                    break;
                await Task.Delay(50);
            }
            Assert.Equal(ServerState.Stopping, duringStop?.State);
            var stopResult = await stop;
            Assert.True(stopResult.Success, stopResult.Message);

            var reconciled = Assert.Single((await SendAsync<DashboardSnapshot>(pipeName, "Dashboard")).Servers);
            Assert.Equal(ServerState.Stopped, reconciled.State);
            Assert.True((await SendAsync<OperationResult>(pipeName, "ShutdownAgent")).Success);
            await agent.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(10));
        }
        finally
        {
            if (!agent.HasExited)
            {
                agent.Kill(entireProcessTree: true);
                await agent.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(10));
            }
            await DeleteFixtureRootAsync(root);
        }
    }

    [Fact(Timeout = 30_000)]
    public async Task Agent_accepts_multiple_sequential_ui_connections_and_shuts_down_cleanly()
    {
        var root = Path.Combine(Path.GetTempPath(), "ChunkPilot-agent-" + Guid.NewGuid().ToString("N"));
        var instanceId = Guid.NewGuid().ToString("N");
        var pipeName = ChunkPilotConstants.PipeNameFor(instanceId);
        Directory.CreateDirectory(root);
        using var process = new Process
        {
            StartInfo = new ProcessStartInfo
            {
                FileName = DotnetPath(),
                Arguments = CommandLineQuoter.QuoteWindowsArgument(AgentDll()),
                WorkingDirectory = RepositoryRoot(),
                UseShellExecute = false,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                CreateNoWindow = true
            }
        };
        process.StartInfo.Environment["CHUNKPILOT_DATA_ROOT"] = root;
        process.StartInfo.Environment["CHUNKPILOT_INSTANCE_ID"] = instanceId;
        IntegrationTestRuntime.IsolateAgentCredentialSource(process.StartInfo, root);
        process.Start();
        try
        {
            OperationResult? first = null;
            var deadline = DateTimeOffset.UtcNow.AddSeconds(10);
            while (DateTimeOffset.UtcNow < deadline && first is null)
            {
                try { first = await SendAsync<OperationResult>(pipeName, "Ping"); }
                catch (Exception exception) when (exception is IOException or TimeoutException) { await Task.Delay(200); }
            }
            Assert.NotNull(first);
            var second = await SendAsync<OperationResult>(pipeName, "Ping");
            Assert.True(second.Success);
            var dashboard = await SendAsync<DashboardSnapshot>(pipeName, "Dashboard");
            Assert.True(dashboard.AgentConnected);
            var shutdown = await SendAsync<OperationResult>(pipeName, "ShutdownAgent");
            Assert.True(shutdown.Success);
            await process.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(10));
            Assert.Equal(0, process.ExitCode);
        }
        finally
        {
            if (!process.HasExited)
                process.Kill(entireProcessTree: true);
            if (Directory.Exists(root))
                Directory.Delete(root, recursive: true);
        }
    }

    [Fact(Timeout = 40_000)]
    public async Task Safe_application_exit_returns_immediately_then_agent_saves_stops_and_exits()
    {
        var root = Path.Combine(Path.GetTempPath(), "ChunkPilot-safe-exit-" + Guid.NewGuid().ToString("N"));
        var instanceId = Guid.NewGuid().ToString("N");
        var pipeName = ChunkPilotConstants.PipeNameFor(instanceId);
        var definition = await CreateStoredFakeServerAsync(root, "slow-stop", TestPortAllocator.Reserve());
        using var process = StartAgent(root, instanceId);
        try
        {
            await WaitForAgentAsync(pipeName);
            var session = await RegisterCurrentUiAsync(pipeName);
            Assert.True((await SendAsync<OperationResult>(pipeName, "Start",
                AuthorizedServerRequest(definition.Id, session, PublicConnectivityOperation.StartServer))).Success);
            var stopwatch = Stopwatch.StartNew();
            var accepted = await SendAsync<OperationResult>(
                pipeName,
                "SafeApplicationExit",
                new SafeApplicationExitRequest(session.Session.SessionId, [definition.Id], DateTimeOffset.UtcNow)
                {
                    SessionCapability = session.SessionCapability
                });
            stopwatch.Stop();
            Assert.True(accepted.Success);
            Assert.True(stopwatch.Elapsed < TimeSpan.FromSeconds(1),
                $"SafeApplicationExit response took {stopwatch.Elapsed}.");
            await process.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(15));
            Assert.Equal(0, process.ExitCode);
            var consoleLog = Directory.EnumerateFiles(Path.Combine(root, "Logs", "Console"), "*.log").Single();
            var text = await File.ReadAllTextAsync(consoleLog);
            Assert.Contains("Saved the game", text);
            Assert.Contains("Stopping server", text);
        }
        finally
        {
            if (!process.HasExited)
                process.Kill(entireProcessTree: true);
            if (Directory.Exists(root))
                Directory.Delete(root, recursive: true);
        }
    }

    [Fact(Timeout = 40_000)]
    public async Task Live_exact_UI_with_disconnected_pipes_keeps_hosting_until_safe_exit()
    {
        var root = Path.Combine(Path.GetTempPath(), "ChunkPilot-ui-crash-" + Guid.NewGuid().ToString("N"));
        var instanceId = Guid.NewGuid().ToString("N");
        var pipeName = ChunkPilotConstants.PipeNameFor(instanceId);
        var definition = await CreateStoredFakeServerAsync(root, "normal", TestPortAllocator.Reserve());
        using var process = StartAgent(root, instanceId);
        try
        {
            await WaitForAgentAsync(pipeName);
            var session = await RegisterCurrentUiAsync(pipeName);
            Assert.True((await SendAsync<OperationResult>(
                pipeName, "Start",
                AuthorizedServerRequest(definition.Id, session, PublicConnectivityOperation.StartServer))).Success);
            await Task.Delay(5_500);
            Assert.False(process.HasExited);
            Assert.Contains((await SendAsync<DashboardSnapshot>(pipeName, "Dashboard")).Servers,
                server => server.Definition.Id == definition.Id && server.State == ServerState.Running);
            var exit = await SendAsync<OperationResult>(pipeName, "SafeApplicationExit",
                new SafeApplicationExitRequest(session.Session.SessionId, [definition.Id], DateTimeOffset.UtcNow)
                {
                    SessionCapability = session.SessionCapability
                });
            Assert.True(exit.Success);
            await process.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(15));
        }
        finally
        {
            if (!process.HasExited)
                process.Kill(entireProcessTree: true);
            if (Directory.Exists(root))
                Directory.Delete(root, recursive: true);
        }
    }

    [Fact(Timeout = 30_000)]
    public async Task Production_startup_cleans_stale_exposure_before_suppressing_restoration()
    {
        var root = Path.Combine(Path.GetTempPath(), "ChunkPilot-stale-startup-" + Guid.NewGuid().ToString("N"));
        var instanceId = Guid.NewGuid().ToString("N");
        var pipeName = ChunkPilotConstants.PipeNameFor(instanceId);
        var port = TestPortAllocator.Reserve();
        var definition = await CreateStoredFakeServerAsync(root, "normal", port);
        await using (var store = new ChunkPilotStore(new AppDataPaths(root)))
        {
            await store.InitializeAsync();
            await store.SetRunningStateAsync(definition.Id, AutostartMode.AgentStart,
                wasRunning: true, LifecycleIntentKind.None);
            await store.UpsertRouterMappingAsync(new RouterMappingRecord
            {
                ServerId = definition.Id,
                DirectInternetEnabled = true,
                ConsentGranted = true,
                PublicLeaseId = Guid.NewGuid(),
                PublicLeaseGeneration = 7,
                PublicLifecycleEpoch = 1
            });
        }

        using var process = StartAgent(root, instanceId);
        try
        {
            await WaitForAgentAsync(pipeName);
            var dashboard = await SendAsync<DashboardSnapshot>(pipeName, "Dashboard");
            var server = Assert.Single(dashboard.Servers);

            Assert.Equal(ServerState.Stopped, server.State);
            Assert.False(IsPortListening(port));
            await using var store = new ChunkPilotStore(new AppDataPaths(root));
            await store.InitializeAsync();
            var mapping = await store.GetRouterMappingAsync(definition.Id);
            Assert.NotNull(mapping);
            Assert.False(mapping.DirectInternetEnabled);
            Assert.False(mapping.ConsentGranted);

            Assert.True((await SendAsync<OperationResult>(pipeName, "ShutdownAgent")).Success);
            await process.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(10));
        }
        finally
        {
            if (!process.HasExited)
                process.Kill(entireProcessTree: true);
            if (Directory.Exists(root))
                Directory.Delete(root, recursive: true);
        }
    }

    [Fact(Timeout = 45_000)]
    public async Task Taskkill_equivalent_exact_UI_process_death_safely_stops_server_and_exits_agent()
    {
        var root = Path.Combine(Path.GetTempPath(), "ChunkPilot-ui-process-death-" + Guid.NewGuid().ToString("N"));
        var instanceId = Guid.NewGuid().ToString("N");
        var pipeName = ChunkPilotConstants.PipeNameFor(instanceId);
        var port = TestPortAllocator.Reserve();
        var definition = await CreateStoredFakeServerAsync(root, "normal", port);
        using var agent = StartAgent(root, instanceId);
        using var uiOwner = StartSyntheticUiOwner(pipeName);
        try
        {
            await WaitForAgentAsync(pipeName);
            var session = await ReadSyntheticUiSessionAsync(uiOwner);
            Assert.True((await SendAsync<OperationResult>(pipeName, "Start",
                AuthorizedServerRequest(definition.Id, session, PublicConnectivityOperation.StartServer))).Success);
            Assert.True(IsPortListening(port));

            uiOwner.Kill(entireProcessTree: true);
            await uiOwner.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(10));
            await agent.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(20));

            Assert.Equal(0, agent.ExitCode);
            Assert.False(IsPortListening(port));
            var consoleLog = Directory.EnumerateFiles(Path.Combine(root, "Logs", "Console"), "*.log").Single();
            var text = await File.ReadAllTextAsync(consoleLog);
            Assert.Contains("Saved the game", text);
            Assert.Contains("Stopping server", text);
        }
        finally
        {
            if (!uiOwner.HasExited)
                uiOwner.Kill(entireProcessTree: true);
            if (!agent.HasExited)
                agent.Kill(entireProcessTree: true);
            if (Directory.Exists(root))
                Directory.Delete(root, recursive: true);
        }
    }

    [Fact(Timeout = 30_000)]
    public async Task Named_pipe_caller_cannot_mint_a_capability_for_another_live_process()
    {
        var root = Path.Combine(Path.GetTempPath(), "ChunkPilot-session-caller-" + Guid.NewGuid().ToString("N"));
        var instanceId = Guid.NewGuid().ToString("N");
        var pipeName = ChunkPilotConstants.PipeNameFor(instanceId);
        using var agent = StartAgent(root, instanceId);
        using var otherProcess = StartPassiveProcess();
        try
        {
            await WaitForAgentAsync(pipeName);
            var exception = await Assert.ThrowsAsync<InvalidOperationException>(
                () => RegisterUiAsync(pipeName, otherProcess));
            Assert.Contains("named-pipe caller", exception.Message, StringComparison.OrdinalIgnoreCase);

            var ownSession = await RegisterCurrentUiAsync(pipeName);
            var exit = await SendAsync<OperationResult>(pipeName, "SafeApplicationExit",
                new SafeApplicationExitRequest(ownSession.Session.SessionId, [], DateTimeOffset.UtcNow)
                {
                    SessionCapability = ownSession.SessionCapability
                });
            Assert.True(exit.Success);
            await agent.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(10));
        }
        finally
        {
            if (!otherProcess.HasExited)
                otherProcess.Kill(entireProcessTree: true);
            if (!agent.HasExited)
                agent.Kill(entireProcessTree: true);
            if (Directory.Exists(root))
                Directory.Delete(root, recursive: true);
        }
    }

    [Fact(Timeout = 30_000)]
    public async Task Missing_UI_capability_refuses_firewall_mutation_before_any_firewall_operation()
    {
        var root = Path.Combine(Path.GetTempPath(), "ChunkPilot-firewall-auth-" + Guid.NewGuid().ToString("N"));
        var instanceId = Guid.NewGuid().ToString("N");
        var pipeName = ChunkPilotConstants.PipeNameFor(instanceId);
        var definition = await CreateStoredFakeServerAsync(root, "normal", TestPortAllocator.Reserve());
        using var agent = StartAgent(root, instanceId);
        try
        {
            await WaitForAgentAsync(pipeName);
            var exception = await Assert.ThrowsAsync<InvalidOperationException>(() =>
                SendAsync<FirewallElevationTicket>(pipeName, "PrepareFirewallAccess",
                    new PrepareFirewallAccessRequest(
                        definition.Id, FirewallHelperOperation.Create, PublicApproved: false)
                    {
                        ConnectivityOperation = PublicConnectivityOperation.PrepareFirewallAccess
                    }));
            Assert.Contains("capability", exception.Message, StringComparison.OrdinalIgnoreCase);
            Assert.False(agent.HasExited);
            Assert.True((await SendAsync<OperationResult>(pipeName, "ShutdownAgent")).Success);
            await agent.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(10));
        }
        finally
        {
            if (!agent.HasExited)
                agent.Kill(entireProcessTree: true);
            if (Directory.Exists(root))
                Directory.Delete(root, recursive: true);
        }
    }

    [Fact(Timeout = 30_000)]
    public async Task Missing_UI_capability_refuses_server_port_change_before_properties_or_definition_mutation()
    {
        var root = Path.Combine(Path.GetTempPath(), "ChunkPilot-properties-auth-" + Guid.NewGuid().ToString("N"));
        var instanceId = Guid.NewGuid().ToString("N");
        var pipeName = ChunkPilotConstants.PipeNameFor(instanceId);
        var originalPort = TestPortAllocator.Reserve();
        var replacementPort = TestPortAllocator.Reserve();
        var definition = await CreateStoredFakeServerAsync(root, "normal", originalPort);
        var propertiesPath = Path.Combine(definition.RootPath, "server.properties");
        await File.WriteAllTextAsync(propertiesPath, $"server-port={originalPort}\r\n");
        using var agent = StartAgent(root, instanceId);
        try
        {
            await WaitForAgentAsync(pipeName);
            var exception = await Assert.ThrowsAsync<InvalidOperationException>(() =>
                SendAsync<OperationResult>(pipeName, "UpdateServerProperties",
                    new ServerPropertiesRequest(definition.Id, new Dictionary<string, string>
                    {
                        ["server-port"] = replacementPort.ToString(System.Globalization.CultureInfo.InvariantCulture)
                    })
                    {
                        ConnectivityOperation = PublicConnectivityOperation.UpdateServerProperties
                    }));
            Assert.Contains("capability", exception.Message, StringComparison.OrdinalIgnoreCase);
            Assert.Equal($"server-port={originalPort}\r\n", await File.ReadAllTextAsync(propertiesPath));
            Assert.Equal(originalPort,
                (await SendAsync<DashboardSnapshot>(pipeName, "Dashboard")).Servers
                .Single(server => server.Definition.Id == definition.Id).Definition.Port);

            var session = await RegisterCurrentUiAsync(pipeName);
            var exit = await SendAsync<OperationResult>(pipeName, "SafeApplicationExit",
                new SafeApplicationExitRequest(session.Session.SessionId, [], DateTimeOffset.UtcNow)
                {
                    SessionCapability = session.SessionCapability
                });
            Assert.True(exit.Success);
            await agent.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(10));
        }
        finally
        {
            if (!agent.HasExited)
                agent.Kill(entireProcessTree: true);
            if (Directory.Exists(root))
                Directory.Delete(root, recursive: true);
        }
    }

    [Fact(Timeout = 60_000)]
    public async Task Forced_agent_death_closes_its_owned_server_job_and_replacement_does_not_restart_it()
    {
        var root = Path.Combine(Path.GetTempPath(), "ChunkPilot-detached-agent-" + Guid.NewGuid().ToString("N"));
        var instanceId = Guid.NewGuid().ToString("N");
        var pipeName = ChunkPilotConstants.PipeNameFor(instanceId);
        var port = TestPortAllocator.Reserve();
        var definition = await CreateStoredFakeServerAsync(root, "survive-eof", port);
        using var firstAgent = StartAgent(root, instanceId);
        Process? replacementAgent = null;
        int? detachedProcessId = null;
        try
        {
            await WaitForAgentAsync(pipeName);
            var firstSession = await RegisterCurrentUiAsync(pipeName);
            Assert.True((await SendAsync<OperationResult>(
                pipeName, "Start",
                AuthorizedServerRequest(definition.Id, firstSession, PublicConnectivityOperation.StartServer))).Success);
            Assert.True(IsPortListening(port), $"Fixture did not listen on port {port}.");

            await using (var store = new ChunkPilotStore(new AppDataPaths(root)))
            {
                await store.InitializeAsync();
                detachedProcessId = (await store.GetProcessIdentityAsync(definition.Id))?.ProcessId;
            }
            Assert.NotNull(detachedProcessId);

            firstAgent.Kill(entireProcessTree: false);
            await firstAgent.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(10));
            var cleanupDeadline = DateTimeOffset.UtcNow.AddSeconds(5);
            while ((IsPortListening(port) || IsProcessAlive(detachedProcessId.Value)) && DateTimeOffset.UtcNow < cleanupDeadline)
                await Task.Delay(50);
            Assert.False(IsPortListening(port), "The exact server Job must close when its Agent dies.");
            Assert.False(IsProcessAlive(detachedProcessId.Value));

            replacementAgent = StartAgent(root, instanceId);
            await WaitForAgentAsync(pipeName);
            var session = await RegisterCurrentUiAsync(pipeName);
            var recovered = (await SendAsync<DashboardSnapshot>(pipeName, "Dashboard")).Servers
                .Single(server => server.Definition.Id == definition.Id);
            Assert.Equal(ServerState.Stopped, recovered.State);
            Assert.Null(recovered.RootProcessId);

            var stop = await SendAsync<OperationResult>(pipeName, "Stop",
                AuthorizedStopRequest(definition.Id, session));
            Assert.True(stop.Success, stop.Message);
            var exit = await SendAsync<OperationResult>(pipeName, "SafeApplicationExit",
                new SafeApplicationExitRequest(session.Session.SessionId, [definition.Id], DateTimeOffset.UtcNow)
                {
                    SessionCapability = session.SessionCapability
                });
            Assert.True(exit.Success, exit.Message);
            await replacementAgent.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(15));

            Assert.False(IsPortListening(port), $"Port {port} remained occupied after detached recovery.");
            Assert.False(IsProcessAlive(detachedProcessId.Value),
                $"Detached process {detachedProcessId} survived replacement-agent exit.");
        }
        finally
        {
            if (!firstAgent.HasExited)
                firstAgent.Kill(entireProcessTree: true);
            if (replacementAgent is { HasExited: false })
                replacementAgent.Kill(entireProcessTree: true);
            replacementAgent?.Dispose();
            if (detachedProcessId is { } processId)
            {
                try
                {
                    using var detached = Process.GetProcessById(processId);
                    if (!detached.HasExited)
                        detached.Kill(entireProcessTree: true);
                }
                catch (ArgumentException) { }
            }
            if (Directory.Exists(root))
                Directory.Delete(root, recursive: true);
        }
    }

    [Fact(Timeout = 40_000)]
    public async Task Replacement_agent_preserves_exact_legacy_detached_process_recovery()
    {
        var root = Path.Combine(Path.GetTempPath(), "ChunkPilot-legacy-detached-" + Guid.NewGuid().ToString("N"));
        var instanceId = Guid.NewGuid().ToString("N");
        var pipeName = ChunkPilotConstants.PipeNameFor(instanceId);
        var port = TestPortAllocator.Reserve();
        var definition = await CreateStoredFakeServerAsync(root, "survive-eof", port);
        var start = new ProcessStartInfo(definition.Executable, definition.Arguments)
        {
            WorkingDirectory = definition.WorkingDirectory, UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true
        };
        ChildProcessEnvironmentPolicy.Apply(start, definition.Environment);
        IntegrationTestRuntime.IsolateAgentCredentialSource(start, root);
        using var legacy = Process.Start(start)!; // Deliberately outside the new server-owned Job.
        Process? agent = null;
        try
        {
            _ = legacy.SafeHandle;
            var deadline = DateTimeOffset.UtcNow.AddSeconds(5);
            while (!IsPortListening(port) && DateTimeOffset.UtcNow < deadline) await Task.Delay(50);
            Assert.True(IsPortListening(port));
            await using (var store = new ChunkPilotStore(new AppDataPaths(root)))
            {
                await store.InitializeAsync();
                await store.UpsertProcessIdentityAsync(new ProcessIdentity
                {
                    ServerId = definition.Id, ProcessId = legacy.Id,
                    ProcessStartTime = new DateTimeOffset(legacy.StartTime),
                    ProcessCreationTicks = ProcessCreationIdentity.Of(legacy.SafeHandle),
                    ExecutablePath = definition.Executable, WorkingDirectory = definition.WorkingDirectory,
                    CommandSignature = ProcessIdentityPolicy.Signature(definition.Executable, definition.Arguments, definition.WorkingDirectory)
                });
            }
            agent = StartAgent(root, instanceId);
            await WaitForAgentAsync(pipeName);
            var session = await RegisterCurrentUiAsync(pipeName);
            var recovered = (await SendAsync<DashboardSnapshot>(pipeName, "Dashboard")).Servers.Single();
            Assert.Equal(ServerState.Unknown, recovered.State);
            var exit = await SendAsync<OperationResult>(pipeName, "SafeApplicationExit",
                new SafeApplicationExitRequest(session.Session.SessionId, [definition.Id], DateTimeOffset.UtcNow)
                { SessionCapability = session.SessionCapability });
            Assert.True(exit.Success, exit.Message);
            await agent.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(15));
            await legacy.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(5));
            Assert.False(IsPortListening(port));
        }
        finally
        {
            if (agent is { HasExited: false }) agent.Kill(entireProcessTree: true);
            if (agent is not null) await agent.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(5));
            agent?.Dispose();
            if (!legacy.HasExited) legacy.Kill();
            await legacy.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(5));
            legacy.Dispose();
            await DeleteFixtureRootAsync(root);
        }
    }

    [Fact(Timeout = 30_000)]
    public async Task Minimize_keeps_hosting_then_WM_CLOSE_is_not_cancelled_and_leaves_no_invisible_UI_process()
    {
        var root = Path.Combine(Path.GetTempPath(), "ChunkPilot-wm-close-" + Guid.NewGuid().ToString("N"));
        var instanceId = Guid.NewGuid().ToString("N");
        using var process = new Process
        {
            StartInfo = new ProcessStartInfo
            {
                FileName = AppExe(),
                WorkingDirectory = Path.GetDirectoryName(AppExe())!,
                UseShellExecute = false
            }
        };
        process.StartInfo.Environment["CHUNKPILOT_DATA_ROOT"] = root;
        process.StartInfo.Environment["CHUNKPILOT_INSTANCE_ID"] = instanceId;
        IntegrationTestRuntime.IsolateAgentCredentialSource(process.StartInfo, root);
        Assert.True(process.Start());
        try
        {
            Assert.True(process.WaitForInputIdle(15_000));
            var windowDeadline = DateTimeOffset.UtcNow.AddSeconds(15);
            while (DateTimeOffset.UtcNow < windowDeadline && !process.HasExited)
            {
                process.Refresh();
                if (process.MainWindowHandle != IntPtr.Zero)
                    break;
                await Task.Delay(100);
            }
            Assert.NotEqual(IntPtr.Zero, process.MainWindowHandle);
            Assert.True(ShowWindow(process.MainWindowHandle, ShowWindowMinimize));
            await Task.Delay(750);
            Assert.False(process.HasExited);
            Assert.True(await TryPingAsync(ChunkPilotConstants.PipeNameFor(instanceId)));
            _ = ShowWindow(process.MainWindowHandle, ShowWindowRestore);
            await Task.Delay(100);
            var stopwatch = Stopwatch.StartNew();
            Assert.True(process.CloseMainWindow());
            await Task.Delay(50);
            _ = process.CloseMainWindow();
            await process.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(3));
            stopwatch.Stop();
            Assert.True(stopwatch.Elapsed < TimeSpan.FromSeconds(3),
                $"WM_CLOSE took {stopwatch.Elapsed}.");
            Assert.True(process.HasExited);
            await Task.Delay(500);
            var agentStillRunning = await TryPingAsync(ChunkPilotConstants.PipeNameFor(instanceId));
            if (agentStillRunning)
                _ = await SendAsync<OperationResult>(
                    ChunkPilotConstants.PipeNameFor(instanceId), "ShutdownAgent");
            Assert.False(agentStillRunning);
        }
        finally
        {
            if (!process.HasExited)
            {
                process.Kill(entireProcessTree: true);
                await process.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(5));
            }
            // WebView2 can release its profile files shortly after the proven App/Agent exit.
            // Retry only fixture deletion; never relax the lifecycle assertions above.
            await DeleteFixtureRootAsync(root);
        }
    }

    [Fact(Timeout = 15_000)]
    public async Task Fixture_cleanup_waits_for_delayed_profile_lock_release_without_touching_sibling()
    {
        var container = Path.Combine(Path.GetTempPath(), "ChunkPilot-cleanup-lock-" + Guid.NewGuid().ToString("N"));
        var root = Path.Combine(container, "profile");
        Directory.CreateDirectory(root);
        var sibling = Path.Combine(container, "unrelated.txt");
        await File.WriteAllTextAsync(sibling, "preserved");
        using var profileLock = new FileStream(Path.Combine(root, "000003.log"), FileMode.Create,
            FileAccess.ReadWrite, FileShare.None);
        try
        {
            var deletion = DeleteFixtureRootAsync(root);
            await Task.Delay(1_500);
            Assert.False(deletion.IsCompleted, "Cleanup must await the actual outstanding file lock.");
            profileLock.Dispose();
            await deletion;
            Assert.False(Directory.Exists(root));
            Assert.Equal("preserved", await File.ReadAllTextAsync(sibling));
        }
        finally
        {
            profileLock.Dispose();
            await DeleteFixtureRootAsync(container);
        }
    }

    [Fact(Timeout = 15_000)]
    public async Task Fixture_cleanup_reports_a_profile_lock_that_never_releases()
    {
        var root = Path.Combine(Path.GetTempPath(), "ChunkPilot-cleanup-held-lock-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        var profilePath = Path.Combine(root, "000003.log");
        using var profileLock = new FileStream(profilePath, FileMode.Create, FileAccess.ReadWrite, FileShare.None);
        try
        {
            await Assert.ThrowsAsync<IOException>(() => DeleteFixtureRootAsync(root));
            Assert.True(File.Exists(profilePath));
        }
        finally
        {
            profileLock.Dispose();
            await DeleteFixtureRootAsync(root);
        }
    }

    private static async Task<T> SendAsync<T>(string pipeName, string operation, object? payload = null)
    {
        using var pipe = new NamedPipeClientStream(".", pipeName,
            PipeDirection.InOut, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
        await pipe.ConnectAsync(1_000);
        using var reader = new StreamReader(pipe, new UTF8Encoding(false), false, 65_536, leaveOpen: true);
        await using var writer = new StreamWriter(pipe, new UTF8Encoding(false), 65_536, leaveOpen: true) { AutoFlush = true };
        var request = new AgentRequest
        {
            Operation = operation,
            Payload = JsonSerializer.SerializeToElement(payload ?? new { }, ProtocolJson.Options)
        };
        await writer.WriteLineAsync(JsonSerializer.Serialize(request, ProtocolJson.Options));
        var response = JsonSerializer.Deserialize<AgentResponse>(await reader.ReadLineAsync() ?? "", ProtocolJson.Options)
                       ?? throw new IOException("Invalid response.");
        if (!response.Success)
            throw new InvalidOperationException(response.Error);
        return response.Payload!.Value.Deserialize<T>(ProtocolJson.Options)
               ?? throw new IOException("Invalid payload.");
    }

    private static NamedPipeClientStream NewPipeClient(string pipeName) => new(
        ".", pipeName, PipeDirection.InOut, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);

    private static async Task<AgentResponse> SendRawAsync(string pipeName, string request)
    {
        using var pipe = NewPipeClient(pipeName);
        await pipe.ConnectAsync(1_000);
        using var reader = new StreamReader(pipe, new UTF8Encoding(false), false, 65_536, leaveOpen: true);
        await using var writer = new StreamWriter(pipe, new UTF8Encoding(false), 65_536, leaveOpen: true) { AutoFlush = true };
        await writer.WriteLineAsync(request);
        return JsonSerializer.Deserialize<AgentResponse>(await reader.ReadLineAsync() ?? "", ProtocolJson.Options)
               ?? throw new IOException("Invalid response.");
    }

    private static async Task DeleteFixtureRootAsync(string root)
    {
        for (var attempt = 0; attempt < 50; attempt++)
        {
            try
            {
                if (Directory.Exists(root))
                    Directory.Delete(root, recursive: true);
                return;
            }
            catch (IOException exception) when (attempt < 49 &&
                (exception.HResult & 0xffff) is 32 or 33)
            {
                await Task.Delay(100);
            }
        }
    }

    private static string RepositoryRoot()
    {
        var current = new DirectoryInfo(AppContext.BaseDirectory);
        while (current is not null && !File.Exists(Path.Combine(current.FullName, "ChunkPilot.sln")))
            current = current.Parent;
        return current?.FullName ?? throw new DirectoryNotFoundException();
    }

    private static string DotnetPath() => IntegrationTestRuntime.DotnetPath(RepositoryRoot());
    private static string AgentDll() => Path.Combine(RepositoryRoot(), "src", "ChunkPilot.Agent", "bin", "Release", "net10.0", "ChunkPilot.Agent.dll");
    private static string AppExe() => Path.Combine(RepositoryRoot(), "src", "ChunkPilot.App", "bin", "Release",
        "net10.0-windows", "ChunkPilot.exe");

    private static Process StartAgent(string root, string instanceId)
    {
        var process = new Process
        {
            StartInfo = new ProcessStartInfo
            {
                FileName = DotnetPath(),
                Arguments = CommandLineQuoter.QuoteWindowsArgument(AgentDll()),
                WorkingDirectory = RepositoryRoot(),
                UseShellExecute = false,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                CreateNoWindow = true
            }
        };
        process.StartInfo.Environment["CHUNKPILOT_DATA_ROOT"] = root;
        process.StartInfo.Environment["CHUNKPILOT_INSTANCE_ID"] = instanceId;
        IntegrationTestRuntime.IsolateAgentCredentialSource(process.StartInfo, root);
        Assert.True(process.Start());
        return process;
    }

    private static Process StartSyntheticUiOwner(string pipeName)
    {
        var process = new Process
        {
            StartInfo = new ProcessStartInfo
            {
                FileName = DotnetPath(),
                Arguments = $"{CommandLineQuoter.QuoteWindowsArgument(FakeServerDll())} ui-session-owner " +
                            CommandLineQuoter.QuoteWindowsArgument(pipeName),
                WorkingDirectory = RepositoryRoot(),
                UseShellExecute = false,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                CreateNoWindow = true
            }
        };
        Assert.True(process.Start());
        return process;
    }

    private static Process StartPassiveProcess()
    {
        var process = new Process
        {
            StartInfo = new ProcessStartInfo
            {
                FileName = DotnetPath(),
                Arguments = $"{CommandLineQuoter.QuoteWindowsArgument(FakeServerDll())} survive-eof",
                WorkingDirectory = RepositoryRoot(),
                UseShellExecute = false,
                RedirectStandardInput = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                CreateNoWindow = true
            }
        };
        Assert.True(process.Start());
        return process;
    }

    private static async Task<UiSessionRegistrationResult> ReadSyntheticUiSessionAsync(Process owner)
    {
        var line = await owner.StandardOutput.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(10));
        var response = JsonSerializer.Deserialize<AgentResponse>(line ?? "", ProtocolJson.Options)
                       ?? throw new IOException("Synthetic UI returned no registration response.");
        if (!response.Success)
            throw new InvalidOperationException(response.Error);
        return response.Payload!.Value.Deserialize<UiSessionRegistrationResult>(ProtocolJson.Options)
               ?? throw new IOException("Synthetic UI returned an invalid registration payload.");
    }

    private static Task<UiSessionRegistrationResult> RegisterCurrentUiAsync(string pipeName)
    {
        using var current = Process.GetCurrentProcess();
        return RegisterUiAsync(pipeName, current);
    }

    private static Task<UiSessionRegistrationResult> RegisterUiAsync(string pipeName, Process owner)
    {
        var creation = ProcessCreationIdentity.Of(owner.SafeHandle);
        Assert.NotEqual(ProcessCreationIdentity.Unknown, creation);
        return SendAsync<UiSessionRegistrationResult>(pipeName, "RegisterUiSession",
            new UiSessionRegistrationRequest(owner.Id, creation));
    }

    private static ServerIdRequest AuthorizedServerRequest(
        Guid serverId,
        UiSessionRegistrationResult session,
        PublicConnectivityOperation operation) =>
        new(serverId)
        {
            Session = new UiSessionCredential
            {
                SessionId = session.Session.SessionId,
                Capability = session.SessionCapability
            },
            ConnectivityOperation = operation
        };

    private static StopRequest AuthorizedStopRequest(Guid serverId, UiSessionRegistrationResult session) =>
        new(serverId)
        {
            Session = new UiSessionCredential
            {
                SessionId = session.Session.SessionId,
                Capability = session.SessionCapability
            },
            ConnectivityOperation = PublicConnectivityOperation.StopServer
        };

    private static async Task WaitForAgentAsync(string pipeName)
    {
        var deadline = DateTimeOffset.UtcNow.AddSeconds(10);
        while (DateTimeOffset.UtcNow < deadline)
        {
            try
            {
                if ((await SendAsync<OperationResult>(pipeName, "Ping")).Success)
                    return;
            }
            catch (Exception exception) when (exception is IOException or TimeoutException or JsonException)
            {
                await Task.Delay(100);
            }
        }
        throw new TimeoutException("Agent did not start.");
    }

    private static async Task<bool> TryPingAsync(string pipeName)
    {
        try
        {
            return (await SendAsync<OperationResult>(pipeName, "Ping")).Success;
        }
        catch (Exception exception) when (exception is IOException or TimeoutException or JsonException)
        {
            return false;
        }
    }

    /// <summary>
    /// Creates the fake server this fixture drives, on a port reserved for this test alone.
    /// </summary>
    /// <remarks>
    /// The port is required rather than defaulted. It used to default to 25565, so any machine running
    /// a real Minecraft server failed these tests for a reason that had nothing to do with the agent:
    /// CP-2026-014. A fixture never assumes a well-known port is free.
    /// </remarks>
    private static async Task<ServerDefinition> CreateStoredFakeServerAsync(
        string dataRoot,
        string mode,
        int port)
    {
        var serverRoot = Path.Combine(dataRoot, "server-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(serverRoot);
        var definition = new ServerDefinition
        {
            Id = Guid.NewGuid(),
            Name = "Safe exit fixture",
            RootPath = serverRoot,
            Executable = DotnetPath(),
            Arguments = $"{CommandLineQuoter.QuoteWindowsArgument(FakeServerDll())} {mode}",
            WorkingDirectory = serverRoot,
            ReadinessPattern = @"Done \(.+?\)!|For help, type",
            StartupTimeoutSeconds = 10,
            ShutdownTimeoutSeconds = 8,
            SaveTimeoutSeconds = 3,
            Port = port,
            Environment = new Dictionary<string, string>
            {
                ["CHUNKPILOT_FAKE_STATUS_PORT"] = port.ToString(System.Globalization.CultureInfo.InvariantCulture)
            }
        };
        await using var store = new ChunkPilotStore(new AppDataPaths(dataRoot));
        await store.InitializeAsync();
        await store.UpsertServerAsync(definition);
        return definition;
    }

    private static string FakeServerDll() =>
        Path.Combine(RepositoryRoot(), "tests", "ChunkPilot.FakeServer", "bin", "Release", "net10.0",
            "ChunkPilot.FakeServer.dll");

    private static bool IsPortListening(int port) =>
        System.Net.NetworkInformation.IPGlobalProperties.GetIPGlobalProperties()
            .GetActiveTcpListeners()
            .Any(endpoint => endpoint.Port == port);

    private static bool IsProcessAlive(int processId)
    {
        try
        {
            using var process = Process.GetProcessById(processId);
            return !process.HasExited;
        }
        catch (ArgumentException)
        {
            return false;
        }
    }

    private const int ShowWindowMinimize = 6;
    private const int ShowWindowRestore = 9;

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool ShowWindow(IntPtr window, int command);
}

[CollectionDefinition("Agent pipe", DisableParallelization = true)]
public sealed class AgentPipeCollection;
