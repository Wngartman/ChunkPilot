using ChunkPilot.Core;

namespace ChunkPilot.App.WebUi;

// Scoped to a single snapshot so switches and log truncation cannot carry evidence forward.
internal sealed class PluginLogEvidence
{
    private const StringComparison IgnoreCase = StringComparison.OrdinalIgnoreCase;
    private readonly List<string> failures = [];
    private readonly List<string> successes = [];

    public PluginLogEvidence(IReadOnlyList<ConsoleLine> console)
    {
        foreach (var line in console)
        {
            var text = line.Text;
            if (text.Contains("Error occurred while enabling", IgnoreCase) ||
                text.Contains("Could not load", IgnoreCase) ||
                text.Contains("Failed to load", IgnoreCase) ||
                text.Contains("InvalidPluginException", IgnoreCase))
                failures.Add(text);
            if (text.Contains("Enabling ", IgnoreCase) ||
                text.Contains("] Loading", IgnoreCase) ||
                text.Contains("] Enabled", IgnoreCase))
                successes.Add(text);
        }
    }

    public (string State, string Detail) For(ModPluginEntry plugin, ServerState? state)
    {
        if (!plugin.Enabled)
            return ("Disabled", "The JAR is in ChunkPilot's disabled plugin storage and cannot load.");
        foreach (var text in failures)
            if (text.Contains(plugin.Name, IgnoreCase))
                return ("Failed", "The current server log contains an explicit load or enable failure for this plugin.");

        if (successes.Count != 0)
        {
            var enabling = $"Enabling {plugin.Name} v";
            var loading = $"[{plugin.Name}] Loading";
            var enabled = $"[{plugin.Name}] Enabled";
            foreach (var text in successes)
                if (text.Contains(enabling, IgnoreCase) || text.Contains(loading, IgnoreCase) || text.Contains(enabled, IgnoreCase))
                    return ("Loaded", "The current server log contains an explicit load or enable line for this plugin.");
        }
        if (state is ServerState.Starting or ServerState.Stopping)
            return ("Pending", "ChunkPilot is waiting for the current lifecycle operation to finish before evaluating load evidence.");
        return state == ServerState.Running
            ? ("Unknown", "The JAR is active, but the bounded current server log contains no explicit load or failure evidence.")
            : ("Not running", "Start the server to collect plugin load evidence. The active JAR alone is not proof that it loaded.");
    }
}
