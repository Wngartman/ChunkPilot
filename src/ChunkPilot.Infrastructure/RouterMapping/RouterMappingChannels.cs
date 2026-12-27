using System.Globalization;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Xml.Linq;

namespace ChunkPilot.Infrastructure;

/// <summary>
/// Sends one datagram from a chosen local address and waits for the gateway's answer.
/// </summary>
/// <remarks>
/// The socket is bound to the selected LAN address rather than to any address, so a request can never
/// leave through a VPN or virtual adapter. Datagrams from anything other than the gateway are discarded:
/// on a home network any host can send to an open UDP port, and none of them are the router.
/// </remarks>
public sealed class UdpGatewayDatagramChannel : IGatewayDatagramChannel
{
    public async Task<byte[]?> ExchangeAsync(
        IPAddress localAddress,
        IPEndPoint gateway,
        byte[] payload,
        TimeSpan timeout,
        Action? onSent,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(localAddress);
        ArgumentNullException.ThrowIfNull(gateway);
        ArgumentNullException.ThrowIfNull(payload);
        using var client = new UdpClient(new IPEndPoint(localAddress, 0));
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        deadline.CancelAfter(timeout);
        try
        {
            var bytesSent = await client.SendAsync(payload, gateway, deadline.Token).ConfigureAwait(false);
            if (!ConfirmCompleteDatagram(bytesSent, payload.Length, onSent))
                return null;
            while (!deadline.Token.IsCancellationRequested)
            {
                var received = await client.ReceiveAsync(deadline.Token).ConfigureAwait(false);
                if (received.RemoteEndPoint.Equals(gateway))
                    return received.Buffer;
            }
            return null;
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            return null;
        }
        catch (SocketException)
        {
            return null;
        }
    }

    /// <summary>
    /// Confirms a send only when the socket accepted the entire datagram. Kept as the smallest internal
    /// seam because a real UDP socket does not offer a deterministic way to produce a successful short
    /// send in a regression test.
    /// </summary>
    internal static bool ConfirmCompleteDatagram(int bytesSent, int payloadLength, Action? onSent)
    {
        if (bytesSent != payloadLength)
            return false;

        // Nothing stronger exists for UDP, which acknowledges nothing. A completed full-length send is
        // the platform's confirmation that the complete datagram was handed to the socket.
        onSent?.Invoke();
        return true;
    }
}

/// <summary>
/// One bounded SSDP M-SEARCH, following the UPnP Device Architecture: HTTPU to 239.255.255.250:1900
/// with the required HOST, MAN and MX headers, collecting unicast answers until MX elapses.
/// </summary>
public sealed class SsdpSearchChannel : ISsdpSearchChannel
{
    private static readonly IPAddress MulticastAddress = IPAddress.Parse("239.255.255.250");
    private const int MulticastPort = 1900;

    public async Task<IReadOnlyList<SsdpDiscoveryResponse>> SearchAsync(
        RouterLanBinding binding,
        IReadOnlyList<string> searchTargets,
        TimeSpan maximumWait,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(binding);
        ArgumentNullException.ThrowIfNull(searchTargets);
        var localAddress = binding.LocalAddress;
        var seconds = Math.Clamp((int)Math.Round(maximumWait.TotalSeconds), 1, 5);
        var results = new List<SsdpDiscoveryResponse>();
        using var client = new UdpClient(new IPEndPoint(localAddress, 0));
        // Windows may route multicast through a different adapter from the selected LAN.
        client.Client.SetSocketOption(SocketOptionLevel.IP, SocketOptionName.MulticastInterface, localAddress.GetAddressBytes());
        // The architecture recommends a small TTL for discovery; the router is one hop away.
        client.Client.SetSocketOption(SocketOptionLevel.IP, SocketOptionName.MulticastTimeToLive, 2);
        var destination = new IPEndPoint(MulticastAddress, MulticastPort);
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        deadline.CancelAfter(TimeSpan.FromSeconds(seconds + 1));
        try
        {
            foreach (var target in searchTargets)
                await client.SendAsync(BuildSearch(target, destination, seconds), destination, deadline.Token)
                    .ConfigureAwait(false);

            // If Wi-Fi filters multicast, ask the known gateway directly within the same budget.
            // A unicast request uses its own HOST, omits MX and needs no multicast membership.
            using var initial = CancellationTokenSource.CreateLinkedTokenSource(deadline.Token);
            initial.CancelAfter(TimeSpan.FromSeconds(seconds));
            await CollectAsync(initial.Token).ConfigureAwait(false);
            if (results.Count == 0 && !deadline.IsCancellationRequested)
            {
                var gateway = new IPEndPoint(binding.GatewayAddress, MulticastPort);
                foreach (var target in searchTargets)
                    await client.SendAsync(BuildSearch(target, gateway, null), gateway, deadline.Token)
                        .ConfigureAwait(false);
            }
            if (results.Count == 0)
                await CollectAsync(deadline.Token).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested) { }
        catch (SocketException) { }
        cancellationToken.ThrowIfCancellationRequested();
        return results;

        async Task CollectAsync(CancellationToken token)
        {
            try
            {
                while (!token.IsCancellationRequested && results.Count < 64)
                {
                    var received = await client.ReceiveAsync(token).ConfigureAwait(false);
                    if (!received.RemoteEndPoint.Address.Equals(binding.GatewayAddress) || received.Buffer.Length > 16384)
                        continue;
                    var parsed = Parse(Encoding.ASCII.GetString(received.Buffer), received.RemoteEndPoint.Address);
                    if (parsed is not null && !results.Contains(parsed))
                        results.Add(parsed);
                }
            }
            catch (OperationCanceledException) when (token.IsCancellationRequested) { }
        }
    }

    internal static byte[] BuildSearch(string target, IPEndPoint destination, int? seconds)
    {
        var mx = seconds.HasValue ? $"MX: {seconds.Value.ToString(CultureInfo.InvariantCulture)}\r\n" : "";
        return Encoding.ASCII.GetBytes(
            "M-SEARCH * HTTP/1.1\r\n" +
            $"HOST: {destination}\r\n" +
            "MAN: \"ssdp:discover\"\r\n" +
            mx + $"ST: {target}\r\n" +
            "USER-AGENT: Windows/10.0 UPnP/1.1 ChunkPilot/1.0\r\n\r\n");
    }

    internal static SsdpDiscoveryResponse? Parse(string message, IPAddress source)
    {
        var lines = message.Split(["\r\n", "\n"], StringSplitOptions.None);
        if (lines.Length == 0 || !lines[0].StartsWith("HTTP/1.1 200", StringComparison.OrdinalIgnoreCase))
            return null;
        var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var line in lines.Skip(1))
        {
            var separator = line.IndexOf(':', StringComparison.Ordinal);
            if (separator <= 0)
                continue;
            headers[line[..separator].Trim()] = line[(separator + 1)..].Trim();
        }
        return headers.TryGetValue("LOCATION", out var location) && location.Length > 0
            ? new SsdpDiscoveryResponse(
                headers.GetValueOrDefault("ST", ""),
                location,
                headers.GetValueOrDefault("USN", ""),
                headers.GetValueOrDefault("SERVER", ""),
                source)
            : null;
    }
}

/// <summary>
/// SOAP control over HTTP, following the UPnP Device Architecture control section: POST with a
/// SOAPACTION header of "serviceType#actionName", a UTF-8 envelope body, and UPnPError faults parsed
/// out of an HTTP 500 response.
/// </summary>
public sealed class UpnpControlChannel : IUpnpControlChannel, IDisposable
{
    internal const int MaximumResponseBytes = 1024 * 1024;
    private static readonly XNamespace Soap = "http://schemas.xmlsoap.org/soap/envelope/";
    private static readonly XNamespace Control = "urn:schemas-upnp-org:control-1-0";

    private readonly HttpClient http;
    private readonly bool ownsHttpClient;
    private readonly TimeSpan timeout;

    public UpnpControlChannel(RouterMappingOptions options, HttpClient? httpClient = null)
    {
        ArgumentNullException.ThrowIfNull(options);
        timeout = options.HttpTimeout;
        ownsHttpClient = httpClient is null;
        // Gateway URLs are local to the selected interface. Do not proxy them or follow redirects.
        http = httpClient ?? new HttpClient(new HttpClientHandler
        {
            AllowAutoRedirect = false,
            UseProxy = false,
            UseCookies = false
        }) { Timeout = options.HttpTimeout };
    }

    public async Task<string> GetDescriptionAsync(Uri url, CancellationToken cancellationToken)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        deadline.CancelAfter(timeout);
        using var response = await http.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, deadline.Token)
            .ConfigureAwait(false);
        response.EnsureSuccessStatusCode();
        return await ReadBoundedAsync(response.Content, deadline.Token).ConfigureAwait(false);
    }

    public async Task<UpnpSoapResponse> InvokeAsync(
        Uri controlUrl,
        string serviceType,
        string action,
        IReadOnlyList<KeyValuePair<string, string>> arguments,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(arguments);
        var body = BuildEnvelope(serviceType, action, arguments);
        using var request = new HttpRequestMessage(HttpMethod.Post, controlUrl)
        {
            Content = new StringContent(body, new UTF8Encoding(false), "text/xml")
        };
        request.Content.Headers.ContentType!.CharSet = "utf-8";
        request.Headers.TryAddWithoutValidation("SOAPACTION", $"\"{serviceType}#{action}\"");
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        deadline.CancelAfter(timeout);
        try
        {
            using var response = await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead,
                deadline.Token).ConfigureAwait(false);
            if ((int)response.StatusCode is >= 300 and < 400)
                return new UpnpSoapResponse(false, new Dictionary<string, string>(StringComparer.Ordinal), 0,
                    "The router redirected the control request.");
            var text = await ReadBoundedAsync(response.Content, deadline.Token).ConfigureAwait(false);
            return ParseResponse(action, response.IsSuccessStatusCode, text, serviceType);
        }
        catch (Exception exception) when (exception is HttpRequestException ||
                                          exception is OperationCanceledException &&
                                          !cancellationToken.IsCancellationRequested)
        {
            return new UpnpSoapResponse(false, new Dictionary<string, string>(StringComparer.Ordinal), 0,
                exception.Message);
        }
    }

    private static async Task<string> ReadBoundedAsync(HttpContent content, CancellationToken cancellationToken)
    {
        // HeadersRead avoids HttpClient's otherwise unbounded eager buffering. This limit covers
        // declared and chunked lengths, and the same deadline covers headers and the entire body.
        await content.LoadIntoBufferAsync(MaximumResponseBytes, cancellationToken).ConfigureAwait(false);
        return await content.ReadAsStringAsync(cancellationToken).ConfigureAwait(false);
    }

    internal static string BuildEnvelope(
        string serviceType, string action, IReadOnlyList<KeyValuePair<string, string>> arguments)
    {
        var builder = new StringBuilder();
        builder.Append("<?xml version=\"1.0\"?>");
        builder.Append("<s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\" ");
        builder.Append("s:encodingStyle=\"http://schemas.xmlsoap.org/soap/encoding/\"><s:Body>");
        builder.Append(CultureInfo.InvariantCulture, $"<u:{action} xmlns:u=\"{Escape(serviceType)}\">");
        foreach (var argument in arguments)
            builder.Append(CultureInfo.InvariantCulture,
                $"<{argument.Key}>{Escape(argument.Value)}</{argument.Key}>");
        builder.Append(CultureInfo.InvariantCulture, $"</u:{action}></s:Body></s:Envelope>");
        return builder.ToString();
    }

    internal static UpnpSoapResponse ParseResponse(
        string action, bool httpSuccess, string body, string? serviceType = null)
    {
        XDocument document;
        try
        {
            document = XDocument.Parse(body);
        }
        catch (System.Xml.XmlException exception)
        {
            return new UpnpSoapResponse(false, new Dictionary<string, string>(StringComparer.Ordinal), 0,
                $"The gateway's answer to {action} was not readable XML: {exception.Message}");
        }

        var fault = document.Descendants(Control + "UPnPError").FirstOrDefault();
        if (fault is not null)
        {
            var code = int.TryParse(fault.Element(Control + "errorCode")?.Value, NumberStyles.Integer,
                CultureInfo.InvariantCulture, out var parsed)
                ? parsed
                : 0;
            return new UpnpSoapResponse(false, new Dictionary<string, string>(StringComparer.Ordinal), code,
                fault.Element(Control + "errorDescription")?.Value ?? "");
        }
        if (!httpSuccess)
            return new UpnpSoapResponse(false, new Dictionary<string, string>(StringComparer.Ordinal), 0,
                $"The gateway rejected {action} without a UPnPError body.");

        var responses = document.Root?.Name == Soap + "Envelope"
            ? document.Root.Elements(Soap + "Body").Elements()
                .Where(element => element.Name.LocalName == action + "Response" &&
                    (serviceType is null || element.Name.NamespaceName == serviceType)).ToArray()
            : [];
        if (responses.Length != 1)
            return new UpnpSoapResponse(false, new Dictionary<string, string>(StringComparer.Ordinal), 0,
                $"The gateway did not return the expected {action} SOAP response.");
        var response = responses[0];
        var values = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var element in response.Elements())
            if (!values.TryAdd(element.Name.LocalName, element.Value))
                return new UpnpSoapResponse(false, values, 0,
                    $"The gateway returned duplicate arguments for {action}.");
        return new UpnpSoapResponse(true, values, 0, "");
    }

    private static string Escape(string value) =>
        value.Replace("&", "&amp;", StringComparison.Ordinal)
            .Replace("<", "&lt;", StringComparison.Ordinal)
            .Replace(">", "&gt;", StringComparison.Ordinal)
            .Replace("\"", "&quot;", StringComparison.Ordinal);

    public void Dispose()
    {
        if (ownsHttpClient)
            http.Dispose();
    }
}
