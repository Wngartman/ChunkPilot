using System.Net;
using System.Text;
using ChunkPilot.Core;
using ChunkPilot.Infrastructure;

namespace ChunkPilot.UnitTests.RouterMapping;

public sealed class GatewayDiscoveryTests
{
    private static readonly RouterLanBinding Binding = new("fixture", "LAN", IPAddress.Parse("192.168.1.8"),
        24, IPAddress.Parse("192.168.1.1"));

    [Fact]
    public void Directed_search_uses_the_known_router_and_omits_multicast_delay()
    {
        var direct = Encoding.ASCII.GetString(SsdpSearchChannel.BuildSearch(FakeUpnpGateway.ServiceType,
            new IPEndPoint(Binding.GatewayAddress, 1900), null));
        Assert.Contains("HOST: 192.168.1.1:1900\r\n", direct, StringComparison.Ordinal);
        Assert.DoesNotContain("MX:", direct, StringComparison.Ordinal);
        Assert.EndsWith("\r\n\r\n", direct, StringComparison.Ordinal);
        var multicast = Encoding.ASCII.GetString(SsdpSearchChannel.BuildSearch(FakeUpnpGateway.ServiceType,
            new IPEndPoint(IPAddress.Parse("239.255.255.250"), 1900), 3));
        Assert.Contains("MX: 3\r\n", multicast, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("0.0.0.0")]
    [InlineData("")]
    [InlineData("timeout")]
    public async Task Device_only_router_uses_the_second_live_service_without_mutation(string first)
    {
        var router = new Device { First = first };
        var result = await router.Provider.DiscoverAsync(Binding, CancellationToken.None);
        Assert.True(result.Supported);
        Assert.Equal("203.0.113.4", result.ExternalAddress);
        Assert.Equal("http://192.168.1.1/working", result.ControlUrl);
        Assert.Equal(["/inactive", "/working"], router.Queries);
    }

    [Theory]
    [InlineData("http://192.168.1.8/other")]
    [InlineData("http://example.invalid/other")]
    [InlineData("http://user@192.168.1.1/other")]
    [InlineData("file:///C:/other")]
    public async Task Discovery_and_stored_mapping_actions_stay_on_the_selected_gateway(string url)
    {
        var router = new Device { Location = url };
        var provider = router.Provider;
        Assert.False((await provider.DiscoverAsync(Binding, CancellationToken.None)).Supported);
        Assert.Equal(0, router.Reads);
        router.Location = "http://192.168.1.1/device";
        router.ControlPath = url;
        Assert.False((await provider.DiscoverAsync(Binding, CancellationToken.None)).Supported);
        var discovery = new RouterDiscoveryResult { Mechanism = RouterMappingMechanism.UpnpIgd,
            Supported = true, ControlUrl = url, ServiceType = FakeUpnpGateway.ServiceType };
        var request = new RouterMappingRequest { Transport = MappingTransport.Tcp,
            InternalPort = 25565, ExternalPort = 25565, LeaseSeconds = 600 };
        await Assert.ThrowsAnyAsync<IOException>(() => provider.QueryAsync(Binding, discovery,
            request.Transport, request.ExternalPort, CancellationToken.None));
        Assert.False((await provider.CreateAsync(Binding, discovery, request, CancellationToken.None)).Success);
        Assert.False((await provider.RemoveAsync(Binding, discovery, request, CancellationToken.None)).Success);
        Assert.Empty(router.Queries);
    }

    private sealed class Device : ISsdpSearchChannel, IUpnpControlChannel
    {
        public string Location { get; set; } = "http://192.168.1.1/device";
        public string? ControlPath { get; set; }
        public string First { get; init; } = "";
        public List<string> Queries { get; } = [];
        public int Reads { get; private set; }
        public UpnpIgdMappingProvider Provider => new(this, this, new RouterMappingOptions());

        public Task<IReadOnlyList<SsdpDiscoveryResponse>> SearchAsync(RouterLanBinding binding,
            IReadOnlyList<string> targets, TimeSpan maximumWait, CancellationToken cancellationToken)
        {
            const string device = "urn:schemas-upnp-org:device:InternetGatewayDevice:1";
            Assert.Contains(device, targets, StringComparer.Ordinal);
            return Task.FromResult<IReadOnlyList<SsdpDiscoveryResponse>>(
                [new(device, Location, "fixture", "fixture", binding.GatewayAddress)]);
        }

        public Task<string> GetDescriptionAsync(Uri url, CancellationToken cancellationToken)
        {
            Reads++;
            return Task.FromResult($"""
                <root xmlns="urn:schemas-upnp-org:device-1-0">
                  <service><serviceType>{FakeUpnpGateway.ServiceType}</serviceType>
                    <controlURL>{ControlPath ?? "/inactive"}</controlURL></service>
                  <service><serviceType>{FakeUpnpGateway.ServiceType}</serviceType>
                    <controlURL>{ControlPath ?? "/working"}</controlURL></service>
                </root>
                """);
        }

        public Task<UpnpSoapResponse> InvokeAsync(Uri controlUrl, string serviceType, string action,
            IReadOnlyList<KeyValuePair<string, string>> arguments, CancellationToken cancellationToken)
        {
            Assert.Equal("GetExternalIPAddress", action);
            Queries.Add(controlUrl.AbsolutePath);
            var address = controlUrl.AbsolutePath == "/working" ? "203.0.113.4" : First;
            return Task.FromResult(new UpnpSoapResponse(address != "timeout",
                new Dictionary<string, string>(StringComparer.Ordinal) { ["NewExternalIPAddress"] = address }, 0, ""));
        }
    }
}
