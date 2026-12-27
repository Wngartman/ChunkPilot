import basics from '../../../../ChunkPilot.Core/Support/basics.json';
import startup from '../../../../ChunkPilot.Core/Support/startup.json';
import java from '../../../../ChunkPilot.Core/Support/java.json';
import network from '../../../../ChunkPilot.Core/Support/network.json';
import players from '../../../../ChunkPilot.Core/Support/players.json';
import performance from '../../../../ChunkPilot.Core/Support/performance.json';
import worlds from '../../../../ChunkPilot.Core/Support/worlds.json';
import plugins from '../../../../ChunkPilot.Core/Support/plugins.json';
import mods from '../../../../ChunkPilot.Core/Support/mods.json';
import recovery from '../../../../ChunkPilot.Core/Support/recovery.json';

export type HelpCategory = 'Getting started' | 'Startup' | 'Java' | 'Networking' | 'Players' | 'Performance' | 'Worlds' | 'Plugins' | 'Mods & modpacks' | 'Backups & recovery';

export interface HelpSource { title: string; url: string; kind: 'official' | 'community'; }
export interface HelpArticle {
  id: string;
  title: string;
  category: HelpCategory;
  aliases: string[];
  exactSignatures: string[];
  plainLanguage: string;
  code?: string;
  safeSteps: string[];
  warnings: string[];

  deepLinks: { label: string; destination: 'general' | 'console' | 'connectivity' | 'players' | 'backups' | 'versions' | 'files' | 'resources' | 'content' | 'overview' }[];
  related: string[];
  sources: HelpSource[];
  lastReviewed: string;
}
type Destination = HelpArticle['deepLinks'][number]['destination'];
const destinations: Record<Destination, string> = {
  general: 'Review server port',
  overview: 'Server overview', console: 'Open console', connectivity: 'Open networking', players: 'Open players',
  backups: 'Open backups', versions: 'Open versions', files: 'Open files', resources: 'Review RAM', content: 'Installed content'
};

const references: Record<string, HelpSource> = {
  paper: { title: 'Paper troubleshooting', url: 'https://docs.papermc.io/paper/basic-troubleshooting/', kind: 'official' },
  plugins: { title: 'Paper plugin installation', url: 'https://docs.papermc.io/paper/adding-plugins/', kind: 'official' },
  update: { title: 'Paper updates and backups', url: 'https://docs.papermc.io/paper/updating/', kind: 'official' },
  profile: { title: 'Paper performance profiling', url: 'https://docs.papermc.io/paper/profiling/', kind: 'official' },
  properties: { title: 'Server settings reference', url: 'https://docs.papermc.io/paper/reference/server-properties/', kind: 'official' },
  start: { title: 'Server installation and Java requirements', url: 'https://docs.papermc.io/paper/getting-started/', kind: 'official' },
  fabric: { title: 'Fabric mod installation', url: 'https://docs.fabricmc.net/players/installing-mods', kind: 'official' },
  neo: { title: 'NeoForge dedicated servers', url: 'https://docs.neoforged.net/user/docs/server/', kind: 'official' },
  neoFaq: { title: 'NeoForge troubleshooting', url: 'https://docs.neoforged.net/user/docs/faq/', kind: 'official' },
  heap: { title: 'Oracle Java memory diagnostics', url: 'https://docs.oracle.com/en/java/javase/25/troubleshoot/troubleshooting-memory-leaks.html', kind: 'official' },
  class: { title: 'Oracle UnsupportedClassVersionError', url: 'https://docs.oracle.com/en/java/javase/17/docs/api/java.base/java/lang/UnsupportedClassVersionError.html', kind: 'official' },
  eula: { title: 'Minecraft EULA', url: 'https://www.minecraft.net/en-us/eula', kind: 'official' },
  firewall: { title: 'Microsoft Windows Firewall', url: 'https://learn.microsoft.com/en-us/windows/security/operating-system-security/network-security/windows-firewall/configure', kind: 'official' },
  star: { title: 'Starlink IP address policy', url: 'https://starlink.com/ws/support/article/1192f3ef-2a17-31d9-261a-a59d215629f4', kind: 'official' },
  pack: { title: 'Modrinth pack format', url: 'https://support.modrinth.com/en/articles/8802351-modrinth-modpack-format-mrpack', kind: 'official' },
  terrain: { title: 'Minecraft terrain blending', url: 'https://www.minecraft.net/en-us/article/caves---cliffs-part-ii-the-features', kind: 'official' },
  multiplayer: { title: 'Minecraft multiplayer troubleshooting', url: 'https://help.minecraft.net/hc/en-us/articles/4408968616077-Minecraft-Multiplayer-Troubleshooting', kind: 'official' },
  accounts: { title: 'Minecraft account requirements', url: 'https://help.minecraft.net/hc/en-us/articles/35930809028749-Minecraft-Requirements-to-Play-Minecraft-Multiplayer-Games', kind: 'official' },
  proxy: { title: 'Velocity forwarding', url: 'https://docs.papermc.io/velocity/player-information-forwarding/', kind: 'official' },
  curse: { title: 'CurseForge server packs', url: 'https://support.curseforge.com/support/solutions/articles/9000278741-setting-up-a-curseforge-minecraft-server', kind: 'official' }
};

export const helpCategories: HelpCategory[] = ['Getting started', 'Startup', 'Java', 'Networking', 'Players', 'Performance', 'Worlds', 'Plugins', 'Mods & modpacks', 'Backups & recovery'];
interface Entry {
  id: string; title: string; category: string; aliases: string[]; signatures: string[]; summary: string;
  steps: string[]; warning: string; destination: string; source: string; code?: string;
}
const catalog: Entry[] = [...basics, ...startup, ...java, ...network, ...players, ...performance, ...worlds, ...plugins, ...mods, ...recovery];

export const helpArticles: HelpArticle[] = catalog.map(entry => {
  const destination = entry.destination as Destination;
  return {
    id: entry.id, title: entry.title, category: entry.category as HelpCategory, aliases: entry.aliases,
    exactSignatures: entry.signatures, code: entry.code, plainLanguage: entry.summary, safeSteps: entry.steps,
    warnings: [entry.warning], sources: [references[entry.source]], lastReviewed: '2026-12-25',
    deepLinks: [{ destination, label: destinations[destination] }],
    related: catalog.filter(other => other.category === entry.category && entry.id !== other.id)
      .sort((a, b) => Number(b.destination === destination) - Number(a.destination === destination)).slice(0, 3).map(other => other.id)
  };
});
