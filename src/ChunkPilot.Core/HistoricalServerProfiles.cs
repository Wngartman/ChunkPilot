namespace ChunkPilot.Core;

/// <summary>Client IDs and dedicated server labels differ, particularly in Alpha.
/// Fingerprints identify locally tested files. They never authorize a download or attest a publisher.</summary>
public sealed record HistoricalServerProfile(string ServerId, string Sha256, params string[] ClientIds)
{
    public bool SupportsStatus => ServerId.StartsWith('1') || ServerId.StartsWith("b1.8", StringComparison.Ordinal);
    public bool UsesUntimedReadyLine => ServerId.StartsWith('a') ||
        ServerId.StartsWith("b1.0", StringComparison.Ordinal) ||
        ServerId.StartsWith("b1.1", StringComparison.Ordinal) ||
        ServerId.StartsWith("b1.2", StringComparison.Ordinal);
}

public static class HistoricalServerProfiles
{
    // See docs/features/HISTORICAL-SERVERS.md for test scope and protocol limits.
    private static readonly HistoricalServerProfile[] Profiles =
    [
        new("a0.1.0", "245c08e96669f8994859242a25aff69d5e385c21a848f6ce0057e0885dad3d63", "a1.0.15"),
        new("a0.1.3", "e39843a18e9315582f45ffa8c0c7f71ba87694375eb1cda7acb21fa3787d8549", "a1.0.16"),
        new("a0.1.4", "6acfb36cbc844836849006d41dc7f42cc1f1801df74f1a51621fe1f3e1d56f58", "a1.0.17_02", "a1.0.17_04"),
        new("a0.2.1", "1981f4402b8ac01a1d6c2d900f28056ff2d6bc913594edb55187c32cc48d10d5", "a1.1.0", "a1.1.2", "a1.1.2_01"),
        new("a0.2.3", "f193941058ff3afebabb53224040aa95c8852832faf0af7d3d8f595c97766d69", "a1.2.0", "a1.2.0_01", "a1.2.0_02", "a1.2.1", "a1.2.1_01"),
        new("a0.2.4", "0def9ea68888bec7d434c5ffefaba861ba549a89c2cd072191624612fd1267d1", "a1.2.2a", "a1.2.2b"),
        new("a0.2.5_02", "3fdbd3556085461f0088ce5f99f12aff0eb3011c568e0a42651c84839e908f49", "a1.2.3", "a1.2.3_01", "a1.2.3_02", "a1.2.3_04"),
        new("a0.2.8", "29bb180262250235131fb53f12d61f438d008620e1b428e372dbadec731f5e09", "a1.2.4_01", "a1.2.5", "a1.2.6"),
        new("1.0.0", "b01cf6322ce3c0bd573314cc5da39b846c6c2a049f3e20eb2cd19ce72203993b", "1.0"),
        new("1.1", "96de0fcc7f9e90d32488ae6710caaa9a3fe94584eca6e7c6b13a2df0707419e1", "1.1"),
        new("1.2.1", "f705cd0709f2dfc19da352768903ff0298e0c150b534e7a959398682fe502b8a", "1.2.1"),
        new("1.2.2", "55a272924d52bd6ed3af852a3b017d2e4db8760939ede9c87067f518047718ec", "1.2.2"),
        new("1.2.3", "7251feae7527569de15eb10e79839d2d254fe5095d0fe46d29034fc90a3514d1", "1.2.3"),
        new("1.2.4", "6b6e4cdd448bb3f5c8943b5fcac2bbbd0ceb716f5c73deaf2888a1366d2539ca", "1.2.4"),
        new("1.2.5", "19285d7d16aee740f5a0584f0d80a4940f273a97f5a3eaf251fc1c6c3f2982d1", "1.2.5"),
        new("b1.0_01", "9512d38480fa2cefb51c2353bf42092d3e7b30b565b34d41212bd764b120b173", "b1.0_01"),
        new("b1.0", "19e399fbb8987b2c181125932895209bfbb2112400d371a0c05f053255724b33", "b1.0"),
        new("b1.1_01", "7b4fbd964f4b321770a1551cf5eb941e182fda666ebcf3a5529c4172f41e7772", "b1.0.2", "b1.1_01"),
        new("b1.1_02", "da4f2217dee1364ab1eb2b8a1b1ac92f315ca734d00d8d80e757fbfc39bb0405", "b1.1_02"),
        new("b1.2_01", "3f265449f5a44a0e0740f68887a241124effce6c1a46d922848bdc081ccb38e5", "b1.2_01", "b1.2_02"),
        new("b1.2", "d86e6a2527bb34c2b1ca1cc1047974cc745cb9dee486d0a2352198e7fa4522e4", "b1.2"),
        new("b1.3-1731", "4cac207200bd058b6eee9dab6ffc50ce2b64cda33ad2a65231b2a68eaef536f8", "b1.3b", "b1.3_01"),
        new("b1.4_01", "40c21e165d361bed94c90cdc5e09e3353c9bc527f6a67ee47675388636920144", "b1.4_01"),
        new("b1.4", "59572e61e6bf84669525f134c5b14e74ac8bdd647ab09a26d5f6c6716464053e", "b1.4"),
        new("b1.5_01", "aa3b415cba1bea6214b8bbcaa82aac95efd545e976cd9d87dfc942e5d29c5932", "b1.5_01"),
        new("b1.5", "113281fec6fbe8e26f01168eef7980fdc726369d14dff9b9753a6395b1a0bbdf", "b1.5"),
        new("b1.6.1", "3604e04db48e78dfd17ad93d7cd38cf5c8b2b2bdd79fb32380f546b0583c8139", "b1.6.1"),
        new("b1.6.2", "533a0616cf6518fc2ffa473c4939cf9aca5655f116cca697018161b7bf93b9a8", "b1.6.2"),
        new("b1.6.3", "75ed7819002209dc564b476ce666dd8c98727afdfaf238f5a209ef7149193360", "b1.6.3"),
        new("b1.6.4", "8dc82d514b3efc6b26b5a50dcdddf97c115fa29deba15934100a3950172e7f80", "b1.6.4"),
        new("b1.6.5", "310ee8fb3f218ff8bd7ac95f8fa3b55c1690d4b0c76c57140f12de5d59a9d91d", "b1.6.5"),
        new("b1.6.6", "af36c9c708ec9b322378acb319b0da8a1d76ac2185c595a077d0c069835b8916", "b1.6.6"),
        new("b1.6", "00b26ba122135e7da53e48b7a17f2a56e80452b6d3dba77c2487532b0bd558f3", "b1.6"),
        new("b1.7.2", "05990438eab2055fd5908edd34926f2665ae89683c88a4fa4f660ef23b6110b3", "b1.7.2"),
        new("b1.7.3", "033a127e4a25a60b038f15369c89305a3d53752242a1cff11ae964954e79ba4d", "b1.7.3"),
        new("b1.7", "af2de079b6b30286c205d9491f62a4cff1136631142ae5a64bfb5ab76e62828e", "b1.7"),
        new("b1.8.1", "abb7c8a5b9ab5bab3fd3cedb7a42394d866ccd9ee5dce792ae82281910106452", "b1.8.1"),
        new("b1.8", "54b9411fcb4efd526a64d9ba807dc98b6fa7eb53045b60c77c811f3dbdf585ae", "b1.8"),
    ];

    private static readonly Dictionary<string, HistoricalServerProfile> ByClient = Profiles
        .SelectMany(profile => profile.ClientIds.Select(id => (id, profile)))
        .ToDictionary(pair => pair.id, pair => pair.profile, StringComparer.OrdinalIgnoreCase);

    public static HistoricalServerProfile? ForClient(string versionId) =>
        ByClient.GetValueOrDefault(versionId);

    public static HistoricalServerProfile? ForHash(string sha256) =>
        Array.Find(Profiles, profile => profile.Sha256.Equals(sha256, StringComparison.OrdinalIgnoreCase));
}
