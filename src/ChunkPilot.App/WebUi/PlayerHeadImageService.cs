using System.Net.Http;
using ChunkPilot.Infrastructure;

namespace ChunkPilot.App.WebUi;

/// <summary>Fetches and crops official Mojang skins without exposing remote URLs to the renderer.</summary>
internal sealed class PlayerHeadImageService : IDisposable
{
    internal const int MaximumSkinBytes = 1_048_576;
    internal const int MaximumCachedPlayers = 128;
    private readonly HttpClient client;
    private readonly bool ownsClient;
    private readonly object cacheLock = new();
    private readonly TimeProvider clock;
    private readonly Dictionary<Guid, (Task<string?> Image, long Started)> cache = [];
    private readonly LinkedList<Guid> lru = [];

    internal PlayerHeadImageService(HttpClient? client = null, TimeProvider? timeProvider = null)
    {
        clock = timeProvider ?? TimeProvider.System;
        this.client = client ?? new HttpClient { Timeout = TimeSpan.FromSeconds(6) };
        ownsClient = client is null;
        this.client.DefaultRequestHeaders.UserAgent.ParseAdd("ChunkPilot/1.3 (local Minecraft server manager)");
    }

    internal Task<string?> GetDataUrlAsync(Guid uuid, CancellationToken cancellationToken = default)
    {
        lock (cacheLock)
        {
            if (cache.TryGetValue(uuid, out var cached))
            {
                lru.Remove(uuid);
                // Share requests, but let a later visit recover after a transient offline failure.
                if (!cached.Image.IsCompleted ||
                    cached.Image.IsCompletedSuccessfully && cached.Image.Result is not null ||
                    clock.GetElapsedTime(cached.Started) < TimeSpan.FromMinutes(1))
                {
                    lru.AddLast(uuid);
                    return cached.Image;
                }
            }

            var pending = DownloadAsync(uuid, cancellationToken);
            cache[uuid] = (pending, clock.GetTimestamp());
            lru.AddLast(uuid);
            while (lru.Count > MaximumCachedPlayers)
            {
                var oldest = lru.First!.Value;
                lru.RemoveFirst();
                cache.Remove(oldest);
            }
            return pending;
        }
    }

    private async Task<string?> DownloadAsync(Guid uuid, CancellationToken cancellationToken)
    {
        try
        {
            var profileUri = new Uri($"https://sessionserver.mojang.com/session/minecraft/profile/{uuid:N}");
            using var profileResponse = await client.GetAsync(profileUri, HttpCompletionOption.ResponseHeadersRead, cancellationToken)
                .ConfigureAwait(false);
            if (!profileResponse.IsSuccessStatusCode || profileResponse.Content.Headers.ContentLength > MaximumSkinBytes)
                return null;
            var profileBytes = await ReadBoundedAsync(profileResponse.Content, MaximumSkinBytes, cancellationToken).ConfigureAwait(false);
            if (profileBytes is null || !DesignSystem.Components.MinecraftSkinProfileParser.TryGetTextureUri(
                    System.Text.Encoding.UTF8.GetString(profileBytes), out var textureUri))
                return null;

            using var imageResponse = await client.GetAsync(textureUri, HttpCompletionOption.ResponseHeadersRead, cancellationToken)
                .ConfigureAwait(false);
            if (!imageResponse.IsSuccessStatusCode || imageResponse.Content.Headers.ContentLength > MaximumSkinBytes)
                return null;
            var bytes = await ReadBoundedAsync(imageResponse.Content, MaximumSkinBytes, cancellationToken).ConfigureAwait(false);
            if (bytes is null)
                return null;

            using var skin = ServerImage.Decode(bytes, 1024, pngOnly: true);
            if (skin.Width < 8 || skin.Width % 8 != 0 ||
                (skin.Height != skin.Width && skin.Height != skin.Width / 2))
                return null;
            var unit = skin.Width / 8;
            using var face = new ServerImage(32, 32);
            for (var y = 0; y < 32; y++)
            for (var x = 0; x < 32; x++)
            {
                var sx = x * unit / 32;
                var sy = unit + y * unit / 32;
                var head = skin[unit + sx, sy];
                var hat = skin[5 * unit + sx, sy];
                face[x, y] = ServerImage.Composite(head, hat);
            }
            return $"data:image/png;base64,{Convert.ToBase64String(face.EncodePng())}";
        }
        catch (Exception exception) when (exception is HttpRequestException or TaskCanceledException or
                                           System.Text.Json.JsonException or FormatException or IOException or
                                           ArgumentException or InvalidOperationException or NotSupportedException or InvalidDataException)
        {
            return null;
        }
    }

    private static async Task<byte[]?> ReadBoundedAsync(HttpContent content, int maximum, CancellationToken cancellationToken)
    {
        await using var input = await content.ReadAsStreamAsync(cancellationToken).ConfigureAwait(false);
        await using var output = new MemoryStream();
        var buffer = new byte[16 * 1024];
        while (true)
        {
            var read = await input.ReadAsync(buffer, cancellationToken).ConfigureAwait(false);
            if (read == 0)
                return output.Length == 0 ? null : output.ToArray();
            if (output.Length + read > maximum)
                return null;
            await output.WriteAsync(buffer.AsMemory(0, read), cancellationToken).ConfigureAwait(false);
        }
    }

    public void Dispose()
    {
        if (ownsClient)
            client.Dispose();
    }
}
