using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using ChunkPilot.App.WebUi;
using System.Drawing;

namespace ChunkPilot.UnitTests;

public sealed class PlayerHeadImageServiceTests
{
    private sealed class TestClock : TimeProvider
    {
        public long Seconds { get; set; }
        public override long TimestampFrequency => 1;
        public override long GetTimestamp() => Seconds;
    }

    [Fact]
    public async Task Failed_heads_are_throttled_then_retried_after_network_recovery()
    {
        var requests = 0;
        var clock = new TestClock();
        using var client = new HttpClient(new DelegateHandler(_ => ++requests switch
        {
            1 => throw new HttpRequestException("offline"),
            2 => Response(Profile("https://textures.minecraft.net/texture/example"), "application/json"),
            _ => Response(SkinPng(), "image/png")
        }));
        using var service = new PlayerHeadImageService(client, clock);
        var uuid = Guid.NewGuid();
        Assert.Null(await service.GetDataUrlAsync(uuid));
        clock.Seconds = 59;
        Assert.Null(await service.GetDataUrlAsync(uuid));
        Assert.Equal(1, requests);
        clock.Seconds = 61;
        Assert.NotNull(await service.GetDataUrlAsync(uuid));
        Assert.Equal(3, requests);
    }

    [Fact]
    public async Task Official_skin_is_cropped_to_a_data_url_and_cached_by_uuid()
    {
        var uuid = Guid.NewGuid();
        var requests = 0;
        var skin = SkinPng();
        var handler = new DelegateHandler(request =>
        {
            requests++;
            if (request.RequestUri!.Host == "sessionserver.mojang.com")
                return Response(Profile("https://textures.minecraft.net/texture/authoritative"), "application/json");
            Assert.Equal("textures.minecraft.net", request.RequestUri.Host);
            return Response(skin, "image/png");
        });
        using var client = new HttpClient(handler) { Timeout = TimeSpan.FromSeconds(2) };
        using var service = new PlayerHeadImageService(client);

        var first = await service.GetDataUrlAsync(uuid);
        var second = await service.GetDataUrlAsync(uuid);

        Assert.NotNull(first);
        Assert.StartsWith("data:image/png;base64,", first, StringComparison.Ordinal);
        Assert.Equal(first, second);
        Assert.Equal(2, requests);
    }

    [Fact]
    public async Task Third_party_texture_host_and_offline_failure_return_the_local_fallback_contract()
    {
        var requests = 0;
        var thirdParty = new DelegateHandler(_ =>
        {
            requests++;
            return Response(Profile("https://example.com/skin.png"), "application/json");
        });
        using var thirdPartyClient = new HttpClient(thirdParty);
        using var service = new PlayerHeadImageService(thirdPartyClient);
        Assert.Null(await service.GetDataUrlAsync(Guid.NewGuid()));
        Assert.Equal(1, requests);

        using var offlineClient = new HttpClient(new DelegateHandler(_ => throw new HttpRequestException("offline")));
        using var offline = new PlayerHeadImageService(offlineClient);
        Assert.Null(await offline.GetDataUrlAsync(Guid.NewGuid()));
    }

    private static string Profile(string textureUrl)
    {
        var payload = JsonSerializer.Serialize(new { textures = new { SKIN = new { url = textureUrl } } });
        var textures = Convert.ToBase64String(Encoding.UTF8.GetBytes(payload));
        return JsonSerializer.Serialize(new { properties = new[] { new { name = "textures", value = textures } } });
    }

    private static byte[] SkinPng()
    {
        return ImageFixture.Encode(64, 64, Color.FromArgb(20, 30, 40));
    }

    private static HttpResponseMessage Response(string content, string mediaType) =>
        new(HttpStatusCode.OK) { Content = new StringContent(content, Encoding.UTF8, mediaType) };

    private static HttpResponseMessage Response(byte[] content, string mediaType)
    {
        var body = new ByteArrayContent(content);
        body.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue(mediaType);
        return new HttpResponseMessage(HttpStatusCode.OK) { Content = body };
    }

    private sealed class DelegateHandler(Func<HttpRequestMessage, HttpResponseMessage> send) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
            Task.FromResult(send(request));
    }
}
