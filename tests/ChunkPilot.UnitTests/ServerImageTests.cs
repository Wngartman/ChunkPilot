using System.Drawing;
using System.Windows.Media.Imaging;
using ChunkPilot.Infrastructure;

namespace ChunkPilot.UnitTests;

public sealed class ServerImageTests
{
    [Fact]
    public void Local_icons_accept_supported_windows_formats_and_enforce_preview_size()
    {
        BitmapEncoder[] encoders = [new PngBitmapEncoder(), new JpegBitmapEncoder(), new GifBitmapEncoder(),
            new TiffBitmapEncoder(), new BmpBitmapEncoder()];
        foreach (var encoder in encoders)
        {
            var bytes = ImageFixture.Encode(384, 256, Color.Red, encoder);
            using var image = ServerImage.Decode(bytes, thumbnail: 96);
            Assert.Equal((96, 64), (image.Width, image.Height));
            Assert.True(image[32, 32].R > 220, $"{encoder.GetType().Name}: {image[32, 32]}");
            if (encoder is not PngBitmapEncoder)
                Assert.Throws<InvalidDataException>(() => ServerImage.Decode(bytes, pngOnly: true));
        }
    }

    [Fact]
    public void Webp_decoding_does_not_require_an_installed_windows_extension()
    {
        var bytes = Convert.FromBase64String("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA");
        using var image = ServerImage.Decode(bytes, catalog: true);
        Assert.Equal((1, 1), (image.Width, image.Height));
    }

    [Fact]
    public void Rotation_and_crop_keep_the_expected_corner_and_alpha()
    {
        var input = ImageFixture.Encode(128, 64, (x, y) =>
            x < 64 ? Color.Red : y < 32 ? Color.Blue : Color.FromArgb(128, 0, 255, 0));
        using var original = ServerImage.Decode(input);
        using var result = original.CropIcon(0, 1, 1, 90);
        var icon = ImageFixture.Read(result.EncodePng()).Frames[0];
        Assert.Equal(Color.Blue.ToArgb(), ImageFixture.Pixel(icon, 50, 50).ToArgb());
        Assert.Equal(128, ImageFixture.Pixel(icon, 10, 10).A);
    }

    [Fact]
    public void Truncated_images_and_invalid_payloads_fail_cleanly()
    {
        var png = ImageFixture.Encode(80, 80, Color.Red);
        Assert.Throws<InvalidDataException>(() => ServerImage.Decode(png[..30]));
        Assert.Throws<InvalidDataException>(() => ServerImage.Decode(new byte[128]));
        Assert.Throws<InvalidDataException>(() => ServerImage.Decode(png, maxPixels: 6399, thumbnail: 16));
    }
}
