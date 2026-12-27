using System.Buffers.Binary;
using System.Net;
using System.Net.Sockets;
using System.Text;
using ChunkPilot.Core;
using ChunkPilot.Infrastructure;

namespace ChunkPilot.UnitTests;

public sealed class MinecraftStatusClientTests
{
    [Theory]
    [InlineData("a1.0.15")]
    [InlineData("a1.2.6")]
    [InlineData("b1.7.3")]
    public async Task Pre_list_servers_receive_no_status_packets(string version)
    {
        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var client = new MinecraftStatusClient();
        Assert.Null(await client.QueryDetailedAsync("127.0.0.1", ((IPEndPoint)listener.LocalEndpoint).Port, version));
        Assert.False(listener.Pending());
    }

    [Fact(Timeout = 10_000)]
    public async Task Accepted_status_socket_that_never_replies_has_a_complete_query_deadline()
    {
        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var port = ((IPEndPoint)listener.LocalEndpoint).Port;
        var query = new MinecraftStatusClient().QueryDetailedAsync("127.0.0.1", port, "1.21.1");
        using var peer = await listener.AcceptTcpClientAsync().WaitAsync(TimeSpan.FromSeconds(2));
        Assert.Null(await query.WaitAsync(TimeSpan.FromSeconds(5)));
    }

    [Fact(Timeout = 5_000)]
    public async Task Caller_cancellation_interrupts_a_status_socket_read()
    {
        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var port = ((IPEndPoint)listener.LocalEndpoint).Port;
        using var cancellation = new CancellationTokenSource();
        var query = new MinecraftStatusClient().QueryDetailedAsync("127.0.0.1", port, "1.21.1", cancellation.Token);
        using var peer = await listener.AcceptTcpClientAsync().WaitAsync(TimeSpan.FromSeconds(2));
        cancellation.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => query.WaitAsync(TimeSpan.FromSeconds(2)));
    }

    [Fact]
    public async Task Query_falls_back_to_the_bounded_legacy_server_list_protocol()
    {
        var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var port = ((IPEndPoint)listener.LocalEndpoint).Port;
        var server = Task.Run(async () =>
        {
            using (var modern = await listener.AcceptTcpClientAsync())
            {
                // The first connection is the modern status attempt. Closing it forces the explicit
                // legacy fallback without emulating an unrelated modern protocol fixture here.
            }
            using var legacy = await listener.AcceptTcpClientAsync();
            await using var stream = legacy.GetStream();
            var request = new byte[2];
            await stream.ReadExactlyAsync(request);
            Assert.Equal(new byte[] { 0xFE, 0x01 }, request);
            var value = "§1\0" + "78\0" + "1.6.4\0" + "Fixture\0" + "2\0" + "12";
            var payload = Encoding.BigEndianUnicode.GetBytes(value);
            var response = new byte[payload.Length + 3];
            response[0] = 0xFF;
            BinaryPrimitives.WriteUInt16BigEndian(response.AsSpan(1, 2), checked((ushort)value.Length));
            payload.CopyTo(response, 3);
            await stream.WriteAsync(response);
        });

        try
        {
            var result = await new MinecraftStatusClient().QueryAsync("127.0.0.1", port);
            Assert.Equal((2, 12), result);
            await server.WaitAsync(TimeSpan.FromSeconds(5));
        }
        finally
        {
            listener.Stop();
        }
    }

    [Theory]
    [InlineData("b1.8.1", false)]
    [InlineData("1.2.5", false)]
    [InlineData("1.3.2", false)]
    [InlineData("1.4.2", true)]
    [InlineData("1.5.2", true)]
    [InlineData("1.6.4", true)]
    public async Task QueryDetailed_sends_the_matching_legacy_ping_first(string version, bool extended)
    {
        var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var port = ((IPEndPoint)listener.LocalEndpoint).Port;
        var server = Task.Run(async () =>
        {
            using var legacy = await listener.AcceptTcpClientAsync();
            await using var stream = legacy.GetStream();
            var request = new byte[extended ? 2 : 1];
            await stream.ReadExactlyAsync(request);
            Assert.Equal(extended ? new byte[] { 0xFE, 0x01 } : new byte[] { 0xFE }, request);
            var value = extended
                ? string.Join('\0', "§1", "78", version, "Fixture MOTD", "3", "20")
                : "Fixture MOTD§3§20";
            var payload = Encoding.BigEndianUnicode.GetBytes(value);
            var response = new byte[payload.Length + 3];
            response[0] = 0xFF;
            BinaryPrimitives.WriteUInt16BigEndian(response.AsSpan(1, 2), checked((ushort)value.Length));
            payload.CopyTo(response, 3);
            await stream.WriteAsync(response);
        });

        try
        {
            var result = await new MinecraftStatusClient()
                .QueryDetailedAsync("127.0.0.1", port, version);
            Assert.NotNull(result);
            Assert.Equal(extended ? PlayerStatusSource.LegacyExtendedStatus : PlayerStatusSource.LegacySimpleStatus, result.Source);
            Assert.True(result.Exact);
            Assert.Equal(3, result.Online);
            Assert.Equal(20, result.Maximum);
            await server.WaitAsync(TimeSpan.FromSeconds(5));
        }
        finally
        {
            listener.Stop();
        }
    }

    [Theory]
    [InlineData("1.0")]
    [InlineData("1.2.5")]
    [InlineData("b1.8.1")]
    [InlineData("a1.2.6")]
    public void Historical_versions_prefer_the_simple_legacy_ping(string version)
    {
        Assert.True(MinecraftStatusClient.PrefersSimpleLegacyPing(version));
    }
}
