# Server help references

Reviewed December 25, 2026. The [offline catalog](../../src/ChunkPilot.Core/Support) contains 122 guides. Of these, 80 have automatic rules with 254 log phrases. The rest cover symptoms, first steps and recovery procedures. Seeing a phrase alone does not establish the root cause of a crash.

## What each source covers

- [Paper troubleshooting](https://docs.papermc.io/paper/basic-troubleshooting/) covers reading the first useful error, isolating changes and collecting logs.
- [Paper plugin installation](https://docs.papermc.io/paper/adding-plugins/) covers plugin folders, dependencies and startup checks.
- [Paper updates and backups](https://docs.papermc.io/paper/updating/) covers backups and updates on a test copy.
- [Paper performance profiling](https://docs.papermc.io/paper/profiling/) covers collecting a profile while the slowdown occurs.
- [Server settings reference](https://docs.papermc.io/paper/reference/server-properties/) covers server settings and the difference between binding and advertising an address.
- [Server installation and Java requirements](https://docs.papermc.io/paper/getting-started/) covers matching the runtime to the specific server release.
- [Fabric mod installation](https://docs.fabricmc.net/players/installing-mods) covers client and server mod installation on Fabric.
- [NeoForge dedicated servers](https://docs.neoforged.net/user/docs/server/) covers creating a NeoForge server and using its startup files.
- [NeoForge troubleshooting](https://docs.neoforged.net/user/docs/faq/) covers version checks, mod isolation and diagnostic reports.
- [Oracle Java memory diagnostics](https://docs.oracle.com/en/java/javase/25/troubleshoot/troubleshooting-memory-leaks.html) covers heap exhaustion, native allocation and the limits of interpreting memory errors.
- [Oracle UnsupportedClassVersionError](https://docs.oracle.com/en/java/javase/17/docs/api/java.base/java/lang/UnsupportedClassVersionError.html) covers class files compiled for an unsupported Java version.
- [Minecraft EULA](https://www.minecraft.net/en-us/eula) covers the terms a server operator must read before accepting.
- [Microsoft Windows Firewall](https://learn.microsoft.com/en-us/windows/security/operating-system-security/network-security/windows-firewall/configure) covers scoped rules, profiles and Windows administration.
- [Starlink IP address policy](https://starlink.com/ws/support/article/1192f3ef-2a17-31d9-261a-a59d215629f4) covers address assignments and the limits of shared IPv4.
- [Modrinth pack format](https://support.modrinth.com/en/articles/8802351-modrinth-modpack-format-mrpack) covers the archive structure and file metadata for .mrpack imports.
- [Minecraft terrain blending](https://www.minecraft.net/en-us/article/caves---cliffs-part-ii-the-features) covers how the vanilla 1.18 transition handled terrain blending.
- [Minecraft multiplayer troubleshooting](https://help.minecraft.net/hc/en-us/articles/4408968616077-Minecraft-Multiplayer-Troubleshooting) covers client connection checks and common multiplayer problems.
- [Minecraft account requirements](https://help.minecraft.net/hc/en-us/articles/35930809028749-Minecraft-Requirements-to-Play-Minecraft-Multiplayer-Games) covers account eligibility and multiplayer permissions.
- [Velocity forwarding](https://docs.papermc.io/velocity/player-information-forwarding/) covers Velocity forwarding modes and backend configuration.
- [CurseForge server packs](https://support.curseforge.com/support/solutions/articles/9000278741-setting-up-a-curseforge-minecraft-server) covers selecting a dedicated server pack and matching a client release.

The terrain reference describes a particular vanilla update. A modded generator, a different seed or a changed datapack can also affect new chunks. Reproduce on a backup with matching versions before changing an existing world.

## What ChunkPilot infers locally

- [Log matching](../../src/ChunkPilot.Core/Troubleshooting.cs) ranks recent specific messages, skips recognized chat and separates player issues from evidence of a process exit. [Crash analysis](../../src/ChunkPilot.Core/CrashAnalysis.cs) labels uncertainty and keeps excerpts for review. The weights rank evidence. They are not measured probabilities.
- [RAM advice](../../src/ChunkPilot.Core/CrashMemoryAdvice.cs) estimates one trial increase from the saved limit, available host memory and other running servers. It needs a matching managed Java launch and a high-confidence heap failure. It cannot infer a pack’s exact requirement or repair a leak.
- The local connection check tests the process, listener and Minecraft status. Router mapping, Windows Firewall and outside access are separate observations. Testing a connection from another network is still useful.
- Help search and scans run locally. Opening a reference launches the browser. Review any exported bundle before sharing.

## Maintaining the catalog

Keep source keys, topic IDs and links in sync with the [Help UI](../../src/ChunkPilot.WebUi/src/features/help/articles.ts). Use a diagnostic code only when a distinctive message is available. Check ambiguous failures alongside successful launches and player chat. [Rule tests](../../tests/ChunkPilot.UnitTests/SupportCoverageTests.cs) check each phrase against the engine. [Help tests](../../src/ChunkPilot.WebUi/src/features/help/HelpCenter.test.tsx) cover searches, references and local navigation. Recheck provider or loader guidance when the supported release changes.
