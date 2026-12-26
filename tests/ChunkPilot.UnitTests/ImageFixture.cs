using System.Drawing;
using System.Windows.Media.Imaging;

namespace ChunkPilot.UnitTests;

// Use WPF as an independent encoder and decoder for the Windows desktop fixtures.
internal static class ImageFixture
{
    public static byte[] Encode(int width, int height, Color color, BitmapEncoder? encoder = null) =>
        Encode(width, height, (_, _) => color, encoder);

    public static byte[] Encode(int width, int height, Func<int, int, Color> pixel, BitmapEncoder? encoder = null)
    {
        encoder ??= new PngBitmapEncoder();
        encoder.Frames.Add(Frame(width, height, pixel));
        using var output = new MemoryStream();
        encoder.Save(output);
        return output.ToArray();
    }

    public static BitmapFrame Frame(int width, int height, Func<int, int, Color> pixel)
    {
        var pixels = new int[checked(width * height)];
        for (var y = 0; y < height; y++)
        for (var x = 0; x < width; x++)
            pixels[y * width + x] = pixel(x, y).ToArgb();
        return BitmapFrame.Create(BitmapSource.Create(width, height, 96, 96,
            System.Windows.Media.PixelFormats.Bgra32, null, pixels, width * 4));
    }

    public static BitmapDecoder Read(byte[] bytes)
    {
        using var stream = new MemoryStream(bytes);
        return BitmapDecoder.Create(stream, BitmapCreateOptions.PreservePixelFormat, BitmapCacheOption.OnLoad);
    }

    public static Color Pixel(BitmapSource image, int x, int y)
    {
        var bitmap = new FormatConvertedBitmap(image, System.Windows.Media.PixelFormats.Bgra32, null, 0);
        var pixel = new int[1];
        bitmap.CopyPixels(new System.Windows.Int32Rect(x, y, 1, 1), pixel, 4, 0);
        return Color.FromArgb(pixel[0]);
    }
}
