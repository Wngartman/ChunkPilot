# Historical Minecraft servers

ChunkPilot uses a provenance-first provider chain. Automatic installation is offered only when an official artifact or an explicitly authorized provider path supplies enough evidence to verify the exact server. Otherwise the UI offers an original user-supplied ZIP, JAR, or folder import and explains why automatic retrieval is unavailable.

## Playing an older version

In **Create server → Vanilla**, choose **Alpha** or **Beta**, or search for an exact ID. **Bring JAR** means you need your own trusted dedicated-server file. Select it and review the file details. Start with an isolated world on **This computer only**. Old servers can lack working account verification. Keep them off the public Internet.

The current [Mojang inventory](https://piston-meta.mojang.com/mc/game/version_manifest_v2.json) includes 21 Alpha SMP client IDs from a1.0.15 through a1.2.6, 26 Beta IDs and seven early releases through 1.2.5. Multiple clients share a server build. Alpha a1.2.6, for example, uses server a0.2.8. The [profile table](../../src/ChunkPilot.Core/HistoricalServerProfiles.cs) lists the exact IDs and SHA-256 fingerprints. Earlier Alpha clients predate [Alpha SMP](https://minecraft.wiki/w/Java_Edition_Alpha_server_0.1.0). Classic, Indev and pre-Classic require separate handling and have no managed profile here.

### What was tested

38 distinct dedicated-server JARs were checked on Windows with Temurin 8, headless launch, a new loopback-only world, saving and console shutdown. File identities were compared with the [BetaCraft server index](https://betacraft.uk/server-archive/server_index.json) or official Mojang metadata for 1.2.5. ChunkPilot does not distribute these JARs or download them from the archive.

- Alpha 0.1.0 replied to a local protocol 13 login. That early implementation lacks modern account checks.
- Seven later Alpha servers and 21 Beta servers before Beta 1.8 answered an initial handshake.
- Beta 1.8, Beta 1.8.1 and seven releases through 1.2.5 returned a legacy server-list status.

ChunkPilot also installed and ran all 53 supplied-JAR profiles via its local Agent, including the client aliases. Each passed a loopback listener check, saved a world and stopped. This covers 21 Alpha, 26 Beta and six early release profiles. The official 1.2.5 JAR passed the [stable release campaign](VANILLA-CERTIFICATION.md).

The managed launch check exposed intermittent world generation failures on Alpha servers 0.1.0 and 0.1.3. A failed server can keep running after a Java class-cast error. ChunkPilot reports the startup failure and keeps the world in place. Stop the process before trying a separate new world. Server 0.1.0 only saves during shutdown. Later builds confirm an explicit save in the console.

In a [separate two-player test](VANILLA-CERTIFICATION.md#two-player-checks), both local clients joined and exchanged a chat message on all 38 builds. These checks do not certify Microsoft sign-in, gameplay, every client alias, or Internet hosting. A recognized file for a different profile is rejected. A modified or unknown build remains unverified. Only use files from a source you trust.

## Exact legacy results

| Minecraft target | Automatic result | Fallback |
| --- | --- | --- |
| 1.2.5 Vanilla | Available from the official Mojang server artifact. Existing compact certification evidence records Java 8, readiness, clean stop, expected files, no GUI, and cleanup. Historical status-query behavior remains explicitly limited. | Import also remains available. |
| 1.0 Vanilla | Mojang's current official metadata does not contain a dedicated-server download. ChunkPilot does not substitute a client JAR or mirror. | Import an original server ZIP, JAR, or folder. |
| Beta 1.8 Vanilla | Mojang's current official metadata does not contain a dedicated-server download. | Import an original server ZIP, JAR, or folder. |
| Beta 1.8.1 Vanilla | Mojang's current official metadata does not contain a dedicated-server download. | Import an original server ZIP, JAR, or folder. |

## Ornithe

ChunkPilot includes typed support for Ornithe Meta v3 headless Fabric and Quilt profiles. It preserves the provider's exact historical game identifiers, validates the official metadata and Maven origins, records launch profile identity and integrity requirements, and supports the exact 1.0, 1.2.5, Beta 1.8, and Beta 1.8.1 metadata targets.

Production automatic creation remains unavailable until the Agent-owned headless materializer and exact runtime certification are complete. Ornithe still requires an original Minecraft server base artifact: 1.2.5 has an official Mojang artifact, while the other three targets require a legitimately obtained user-supplied base JAR. ChunkPilot does not download them from community mirrors.

Legacy Fabric does not publish builds for these exact four targets. Historical Forge has a distinct official archive shape for 1.2.5 and is not treated as a modern installer JAR; it remains unavailable until that archive path is independently inspected and runtime-certified.

## Import safety

Native pickers return a short-lived opaque token to the WebUI, never a native path. The Agent reopens and rehashes the selected input before use, rejects traversal, reparse points, path collisions, reserved Windows names, excessive expansion, and executable pack scripts, then installs through unique staging and transactional registration. The source remains unchanged.
