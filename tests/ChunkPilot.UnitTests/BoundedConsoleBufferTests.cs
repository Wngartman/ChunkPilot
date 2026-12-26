using ChunkPilot.Core;

namespace ChunkPilot.UnitTests;

public sealed class BoundedConsoleBufferTests
{
    [Fact]
    public void Tails_are_bounded_and_independent_across_wraps()
    {
        var buffer = new BoundedConsoleBuffer(100);
        Assert.Empty(buffer.Snapshot());
        buffer.Add("stdout", "\u001b[32mready ✓\u001b[0m");
        var first = Assert.Single(buffer.Snapshot());
        Assert.Equal("ready ✓", first.Text);
        for (var i = 2; i <= 100; i++)
            buffer.Add("stdout", i.ToString());
        var full = buffer.Snapshot(int.MaxValue);
        for (var i = 101; i <= 205; i++)
            buffer.Add("stderr", i.ToString());

        Assert.Empty(buffer.Snapshot(0));
        Assert.Empty(buffer.Snapshot(-1));
        Assert.Equal(first, full[0]);
        Assert.Equal(100, full[^1].Sequence);
        Assert.Equal(Enumerable.Range(106, 100).Select(i => (long)i), buffer.Snapshot().Select(line => line.Sequence));
        Assert.Equal(Enumerable.Range(196, 10).Select(i => i.ToString()), buffer.Snapshot(10).Select(line => line.Text));
        Assert.Equal("stderr", Assert.Single(buffer.Snapshot(1)).Stream);
    }

    [Fact]
    public void Concurrent_streams_publish_a_contiguous_tail_in_sequence_order()
    {
        var buffer = new BoundedConsoleBuffer(217);
        Parallel.For(0, 10_000, i => buffer.Add(i % 2 == 0 ? "stdout" : "stderr", i.ToString()));
        var tail = buffer.Snapshot();
        Assert.Equal(Enumerable.Range(9784, 217).Select(i => (long)i), tail.Select(line => line.Sequence));
        Assert.Equal(217, tail.Select(line => line.Text).Distinct().Count());
    }
}
