using System.Drawing;
using System.Runtime.InteropServices;
using PhotoSauce.MagicScaler;
using PhotoSauce.MagicScaler.Transforms;
using PhotoSauce.NativeCodecs.Libwebp;

namespace ChunkPilot.Infrastructure;

/// <summary>One decoded, unpremultiplied BGRA frame. No open files or attached source metadata.</summary>
public sealed class ServerImage : BitmapPixelSource
{
    public const int MaxSourceBytes = 32 * 1024 * 1024;
    private readonly byte[] pixels;
    protected override ReadOnlySpan<byte> Span => pixels;
    public ReadOnlySpan<byte> Pixels => pixels;

    static ServerImage()
    {
        CodecManager.Configure(codecs =>
        {
            codecs.Clear();
            if (OperatingSystem.IsWindows())
                codecs.UseWicCodecs(WicCodecPolicy.BuiltIn);
            codecs.UseLibwebp();
        });
    }

    public ServerImage(int width, int height) : base(PixelFormats.Bgra32bpp, width, height, checked(width * 4))
    {
        pixels = new byte[checked(width * height * 4)];
    }

    public Color this[int x, int y]
    {
        get => Color.FromArgb(MemoryMarshal.Read<int>(Pixel(x, y)));
        set => BitConverter.TryWriteBytes(Pixel(x, y), value.ToArgb());
    }

    private Span<byte> Pixel(int x, int y)
    {
        ArgumentOutOfRangeException.ThrowIfNegative(x);
        ArgumentOutOfRangeException.ThrowIfGreaterThanOrEqual(x, Width);
        ArgumentOutOfRangeException.ThrowIfNegative(y);
        ArgumentOutOfRangeException.ThrowIfGreaterThanOrEqual(y, Height);
        return pixels.AsSpan((y * Width + x) * 4, 4);
    }

    public static ServerImage Decode(byte[] data, int maxDimension = 40_000_000, long maxPixels = 40_000_000,
        bool pngOnly = false, int thumbnail = 0, bool catalog = false)
    {
        using var input = new MemoryStream(data, writable: false);
        return Decode(input, maxDimension, maxPixels, pngOnly, thumbnail, catalog);
    }

    public static ServerImage Decode(Stream input, int maxDimension = 40_000_000, long maxPixels = 40_000_000,
        bool pngOnly = false, int thumbnail = 0, bool catalog = false)
    {
        if (input.Length is <= 0 or > MaxSourceBytes)
            throw new InvalidDataException("The image is empty or larger than 32 MB.");
        try
        {
            var info = ImageFileInfo.Load(input);
            if (info.MimeType is not ("image/png" or "image/jpeg" or "image/webp") &&
                (catalog || info.MimeType is not ("image/gif" or "image/bmp" or "image/tiff")))
                throw new InvalidDataException("Unsupported image format.");
            if (pngOnly && info.MimeType != "image/png")
                throw new InvalidDataException("The server icon must be a PNG.");
            if (info.Frames.Count == 0)
                throw new InvalidDataException("The image contains no usable frame.");
            var frame = info.Frames[0];
            if (frame.Width <= 0 || frame.Height <= 0 || frame.Width > maxDimension ||
                frame.Height > maxDimension || (long)frame.Width * frame.Height > maxPixels)
                throw new InvalidDataException("The image dimensions exceed the supported limit.");
            input.Position = 0;
            var settings = new ProcessImageSettings
            {
                OrientationMode = OrientationMode.Normalize,
                ColorProfileMode = ColorProfileMode.Ignore,
                Sharpen = false,
                ResizeMode = CropScaleMode.Max,
                Width = thumbnail,
                Height = thumbnail
            };
            using var pipeline = MagicImageProcessor.BuildPipeline(input, settings);
            pipeline.AddTransform(new FormatConversionTransform(PixelFormats.Bgra32bpp));
            var source = pipeline.PixelSource;
            if (source.Width <= 0 || source.Height <= 0 || source.Width > maxDimension ||
                source.Height > maxDimension || (long)source.Width * source.Height > maxPixels)
                throw new InvalidDataException("The decoded image dimensions exceed the supported limit.");
            var image = new ServerImage(source.Width, source.Height);
            image.CopyFrame(source);
            return image;
        }
        catch (Exception ex) when (ex is ArgumentException or NotSupportedException or InvalidOperationException or
                                   COMException or OverflowException or IndexOutOfRangeException)
        {
            throw new InvalidDataException("The image could not be decoded.", ex);
        }
    }

    private void CopyFrame(IPixelSource source)
    {
        // PNG output pipelines may drop the alpha channel for opaque inputs.
        if (source.Format == PixelFormats.Bgra32bpp)
        {
            source.CopyPixels(new Rectangle(0, 0, Width, Height), Width * 4, pixels);
            return;
        }
        var channels = source.Format == PixelFormats.Bgr24bpp ? 3 : source.Format == PixelFormats.Grey8bpp ? 1 :
            throw new InvalidDataException("The image uses an unsupported pixel format.");
        var row = new byte[Width * channels];
        for (var y = 0; y < Height; y++)
        {
            source.CopyPixels(new Rectangle(0, y, Width, 1), row.Length, row);
            for (var x = 0; x < Width; x++)
            {
                var target = (y * Width + x) * 4;
                var index = x * channels;
                pixels[target] = row[index];
                pixels[target + 1] = row[channels == 3 ? index + 1 : index];
                pixels[target + 2] = row[index + channels - 1];
                pixels[target + 3] = 255;
            }
        }
    }

    public static Color Composite(Color background, Color overlay)
    {
        if (overlay.A == 0) return background;
        if (overlay.A == 255 || background.A == 0) return overlay;
        var alpha = overlay.A / 255d;
        var under = (1 - alpha) * background.A / 255d;
        var opacity = alpha + under;
        int Blend(byte top, byte bottom) => (int)Math.Round((top * alpha + bottom * under) / opacity);
        return Color.FromArgb((int)Math.Round(255 * opacity), Blend(overlay.R, background.R),
            Blend(overlay.G, background.G), Blend(overlay.B, background.B));
    }

    public void AdjustColors(double brightness, double contrast, double saturation)
    {
        if (brightness == 1 && contrast == 1 && saturation == 1) return;
        static int Byte(double value) => (int)Math.Clamp(Math.Round(value), 0, 255);
        double Adjust(byte channel) => (Math.Min(255, channel * brightness) - 127.5) * contrast + 127.5;
        for (var y = 0; y < Height; y++)
        for (var x = 0; x < Width; x++)
        {
            var color = this[x, y];
            var r = Adjust(color.R);
            var g = Adjust(color.G);
            var b = Adjust(color.B);
            var luma = .2126 * r + .7152 * g + .0722 * b;
            int Saturate(double channel) => Byte(luma + (channel - luma) * saturation);
            this[x, y] = Color.FromArgb(color.A, Saturate(r), Saturate(g), Saturate(b));
        }
    }

    public byte[] EncodePng()
    {
        var settings = new ProcessImageSettings { Sharpen = false, ColorProfileMode = ColorProfileMode.Ignore };
        if (!settings.TrySetEncoderFormat(ImageMimeTypes.Png))
            throw new InvalidOperationException("The Windows PNG encoder is unavailable.");
        using var output = new MemoryStream();
        MagicImageProcessor.ProcessImage(this, output, settings);
        return output.ToArray();
    }

    public ServerImage CropIcon(double x, double y, double size, int rotation = 0)
    {
        var swapped = rotation is 90 or 270;
        var crop = ChunkPilot.Core.ServerIconPixelCrop.FromNormalized(
            swapped ? Height : Width, swapped ? Width : Height, x, y, size);
        var output = new ServerImage(64, 64);
        for (var row = 0; row < 64; row++)
        for (var col = 0; col < 64; col++)
        {
            var u = crop.X + (2 * col + 1) * crop.Size / 128;
            var v = crop.Y + (2 * row + 1) * crop.Size / 128;
            output[col, row] = rotation switch
            {
                90 => this[v, Height - 1 - u],
                180 => this[Width - 1 - u, Height - 1 - v],
                270 => this[Width - 1 - v, u],
                _ => this[u, v]
            };
        }
        return output;
    }
}
