import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Archive, Box, Check, CircleAlert, CircleHelp, Code2, File, Folder, FolderOpen, Globe2, History, MoreHorizontal, Play, RotateCw, Send, Server as ServerIcon, Settings, Share2, ShieldCheck, Square, Terminal, Trash2, Users, Wifi, X } from '../design-system/Icons';
import type { ConnectivitySnapshot, ManagedContentOperation, MigrationResolutionChoice, PlayerEntry, PluginInventoryEntry, PluginInstallPlan, PluginProject, PluginProviderStatus, PluginRelease, ServerDeletionMode, ServerDeletionPreflight, ServerHealthIssue, ServerSummary, TextFileContent, UpdateMigrationReview, UpdateSummary, VersionEntry } from '../bridge/types';
import { Button, IconButton, ConfirmDialog, Dialog, EmptyState, PanelTitle, SearchInput, SelectInput, Sparkline, StatusBadge, Switch, TextInput } from '../design-system/Primitives';
import { ActionMenu } from '../design-system/ActionMenu';
import { useAppStore } from '../state/store';
import { lifecycleAction } from './lifecycle';
import { useConsoleFollow } from './consoleFollow';
import { IconCropEditor } from './server-appearance/IconCropEditor';
import type { IconEdit } from './server-appearance/iconCrop';
import { MotdEditor } from './server-appearance/MotdEditor';
import { validateMotd } from './server-appearance/motd';
import { MemoryControl } from './memory/MemoryControl';
import { VersionBrowser, VersionDetails } from './versions/VersionBrowser';
import type { MinecraftVersionCatalog } from './versions/types';
import { missingInstalledBuildTitle, versionHealthLabel } from './versions/presentation';
import appearance from './server-appearance/ServerAppearance.module.css';
import page from './Page.module.css';
import styles from './ServerWorkspace.module.css';
import pluginStyles from './PluginsPage.module.css';
import { useGuardedNavigation, useUnsavedChangesGuard } from '../app/NavigationGuard';
import { runMeasuredNavigation } from '../app/performance';
import { PluginConfigEditor } from './plugin-config/PluginConfigEditor';
import { ConnectionSummary, connectionChoice } from './connectivity/ConnectionSummary';
import { installedPackIdentity, installedPackUpdate } from './modpacks/installedPack';
import { HeapRepair, LocalCheck, PortSuggestion, ServerScan } from './help/ServerChecks';
import { ServerStartupStatus } from './ServerStartupStatus';

type Tab = 'overview' | 'console' | 'players' | 'files' | 'content' | 'backups' | 'versions' | 'settings';
function tabAvailable(server: ServerSummary, tab: Tab) {
  if (tab === 'overview' || tab === 'settings') return true;
  if (tab === 'content') return server.capabilities.content !== 'unsupported';
  return server.capabilities[tab];
}

interface PaperBuildEvidence {
  id: number;
  label: string;
  channel: 'Stable' | 'Beta' | 'Alpha' | 'Unknown';
  publishedAt: string | null;
  sizeBytes: number | null;
  hasIntegrityMetadata: boolean;
  selectable: boolean;
  support: 'Recommended' | 'Verified' | 'Experimental' | 'Unavailable';
  supportReason: string;
  provenance: string;
  certification: { level: string; runtimeValidatedAt?: string | null; evidence?: string[]; limitations?: string[] };
}
interface PaperBuildEvidenceCatalog {
  available: boolean;
  message: string;
  fromCache: boolean;
  stale: boolean;
  retrievedAt: string | null;
  minecraftVersion: string;
  builds: PaperBuildEvidence[];
}
interface LoaderBuildEvidence {
  id: string;
  label: string;
  loaderVersion: string;
  installerVersion: string;
  channel: 'Stable' | 'Beta' | 'Experimental';
  sizeBytes: number | null;
  hasIntegrityMetadata: boolean;
  selectable: boolean;
  support: 'Recommended' | 'Verified' | 'Experimental' | 'Unavailable';
  supportReason: string;
  provenance: string;
  certification: { level: string; runtimeValidatedAt?: string | null; evidence?: string[]; limitations?: string[] };
}
interface LoaderBuildEvidenceCatalog {
  platform: 'Fabric' | 'Quilt' | 'Forge' | 'NeoForge';
  available: boolean;
  message: string;
  fromCache: boolean;
  stale: boolean;
  retrievedAt: string | null;
  minecraftVersion: string;
  builds: LoaderBuildEvidence[];
}
const bytes = (value: number | null) => value == null ? 'Unavailable' : value >= 1024 ** 3 ? `${(value / 1024 ** 3).toFixed(2)} GB` : value >= 1024 ** 2 ? `${(value / 1024 ** 2).toFixed(1)} MB` : value >= 10 * 1024 ? `${(value / 1024).toFixed(1)} KB` : `${value.toLocaleString()} B`;
const tone = (server: ServerSummary) => server.state === 'Running' ? 'success' : server.state === 'Crashed' || server.state === 'Unresponsive' ? 'danger' : ['Starting', 'Restarting'].includes(server.state) ? 'info' : ['BackingUp', 'Restoring'].includes(server.state) ? 'warning' : 'neutral';
const contentLabel = (server: ServerSummary) => server.capabilities.content === 'plugins' ? 'Plugins' : server.capabilities.content === 'mods' ? 'Mods' : server.capabilities.content === 'modpack' ? 'Modpack' : server.capabilities.content === 'datapacks' ? 'Datapacks' : 'Content';
export const measureConsoleRow = (element: Element): number => Math.max(24, Math.ceil(Math.max(element.getBoundingClientRect().height, (element as HTMLElement).scrollHeight)) + 1);

export function ServerWorkspace({ serverId, onOpenHelp = () => undefined }: { serverId: string; onOpenHelp?: (articleId: string) => void }) {
  const snapshot = useAppStore(state => state.snapshot)!;
  const command = useAppStore(state => state.command);
  const busy = useAppStore(state => state.busy);
  const query = new URLSearchParams(window.location.search);
  const requestedTab = query.get('tab') as Tab | null;
  const requestedSettingsCategory = query.get('settings');
  const [selectedTab, setTab] = useState<Tab>(() => requestedTab && ['overview', 'console', 'players', 'files', 'content', 'backups', 'versions', 'settings'].includes(requestedTab) ? requestedTab : 'overview');
  const [settingsCategory, setSettingsCategory] = useState(() => requestedSettingsCategory && ['Appearance', 'General', 'Gameplay', 'Resources', 'Connectivity'].includes(requestedSettingsCategory) ? requestedSettingsCategory : 'Appearance');
  const [menuOpen, setMenuOpen] = useState(() => { const query = new URLSearchParams(window.location.search); return query.get('menu') === 'open' || query.get('mode') === 'menu'; });
  const [shareOpen, setShareOpen] = useState(() => query.get('mode')?.startsWith('share') === true);
  const [deleteOpen, setDeleteOpen] = useState(() => query.get('mode') === 'delete');
  const [deletePreflight, setDeletePreflight] = useState<ServerDeletionPreflight | null>(null);
  const closeShare = useCallback(() => setShareOpen(false), []);
  const navigate = useGuardedNavigation();
  const server = snapshot.servers.find(item => item.id === serverId);
  const tab = server && tabAvailable(server, selectedTab) ? selectedTab : 'overview';
  const scopedSnapshotReady = Boolean(server && snapshot.selectedServerId === server.id);
  const detailsReady = Boolean(server && snapshot.workspace?.serverId === server.id && snapshot.workspace.state === 'Ready');
  const [showColdOpening, setShowColdOpening] = useState(false);
  useEffect(() => {
    if (scopedSnapshotReady) { setShowColdOpening(false); return; }
    const timer = window.setTimeout(() => setShowColdOpening(true), 150);
    return () => window.clearTimeout(timer);
  }, [server?.id, scopedSnapshotReady]);
  const workspace = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const main = workspace.current?.closest('main');
    if (main) main.scrollTop = 0;
  }, [server?.id, tab]);
  useEffect(() => { if (server && scopedSnapshotReady) void command('workspace.load', { serverId: server.id, destination: tab }).catch(() => undefined); }, [tab, server?.id, scopedSnapshotReady]);
  if (!server) return null;
  const tabs: { id: Tab; label: string; icon: typeof ServerIcon }[] = [
    { id: 'overview', label: 'Overview', icon: ServerIcon },
    { id: 'console', label: 'Console', icon: Terminal },
    { id: 'players', label: 'Players', icon: Users },
    { id: 'files', label: 'Files', icon: Folder },
    { id: 'content', label: contentLabel(server), icon: Box },
    { id: 'backups', label: 'Backups', icon: Archive },
    { id: 'versions', label: 'Versions', icon: History },
    { id: 'settings', label: 'Settings', icon: Settings }
  ];
  const isRunning = server.state === 'Running';
  const lifecyclePending = busy.has('servers.start') || busy.has('servers.stop') || busy.has('servers.restart');
  const lifecycle = lifecycleAction(server, lifecyclePending);
  const runLifecycle = () => { if (lifecycle.method) runMeasuredNavigation('server-lifecycle-ack', () => void command(lifecycle.method!, { serverId: server.id })); };
  const openSettings = (category: string) => navigate(() => runMeasuredNavigation(`server-settings-${category.toLowerCase()}`, () => { setMenuOpen(false); setSettingsCategory(category); setTab('settings'); }));
  const openDelete = () => {
    setMenuOpen(false);
    setDeleteOpen(true);
    setDeletePreflight(null);
  };
  useEffect(() => {
    if (!deleteOpen || deletePreflight || !server) return;
    let active = true;
    void command<ServerDeletionPreflight>('servers.deletePreflight', { serverId: server.id })
      .then(review => { if (active && review.serverId === server.id) setDeletePreflight(review); })
      .catch(() => { if (active) setDeleteOpen(false); });
    return () => { active = false; };
  }, [deleteOpen, deletePreflight, server?.id]);
  const packIdentity = server.modpack && installedPackIdentity(server.modpack);
  const packLabel = packIdentity && (packIdentity.name === server.name ? packIdentity.release : packIdentity.name);
  return <div ref={workspace} className={styles.workspace} data-console={tab === 'console' || undefined}>
    <section className={styles.hero}>
      <div className={styles.heroInner}><div className={styles.heroTop}>
        <div className={styles.identity}><div className={styles.serverIcon}>{server.iconUrl ? <img src={server.iconUrl} alt="" aria-hidden="true" /> : <ServerIcon size={22} />}</div><div><h1 title={server.name}>{server.name}</h1><div className={styles.meta}><StatusBadge tone={tone(server)}>{server.state}</StatusBadge><span><Box size={13} />{server.ecosystem}</span>{packLabel && tab !== 'content' && <span title={packLabel}><Archive size={13} /><span className={styles.packLabel}>{packLabel}</span></span>}{server.gameKind === 'Minecraft' && <span><Code2 size={13} />Minecraft {server.minecraftVersion}{server.loaderVersion ? ` · ${server.loaderVersion}` : ''}</span>}{(tab !== 'overview' && tab !== 'players' && server.playersOnline != null) && <span><Users size={13} />{`${server.playersOnline}${server.playersMaximum == null ? '' : ` / ${server.playersMaximum}`} online`}</span>}{isRunning && tab !== 'overview' && tab !== 'settings' && <span><Wifi size={13} />{connectionChoice(server).badge}</span>}</div></div></div>
        <div className={styles.actions}><Button icon={<Share2 size={14} />} onClick={() => setShareOpen(true)}>Share</Button><Button disabled={lifecycle.pending} variant={lifecycle.destructive ? 'danger' : 'primary'} icon={lifecycle.destructive ? <Square size={12} /> : <Play size={13} />} onClick={runLifecycle}>{lifecycle.label}</Button><ActionMenu label={`More actions for ${server.name}`} trigger={<MoreHorizontal size={17} />} open={menuOpen} onOpenChange={next => next ? runMeasuredNavigation('server-actions-menu', () => setMenuOpen(true)) : setMenuOpen(false)} items={[
          ...(isRunning ? [{ label: 'Restart server', icon: <RotateCw size={15} />, onSelect: () => void command('servers.restart', { serverId: server.id }) }] : []),
          { label: 'Open server folder', icon: <FolderOpen size={15} />, onSelect: () => void command('servers.openFolder', { serverId: server.id }) },
          { label: 'Rename server', icon: <Settings size={15} />, onSelect: () => void command('servers.rename', { serverId: server.id }) },
          { label: 'Edit server appearance', icon: <ServerIcon size={15} />, onSelect: () => openSettings('Appearance') },
          { label: 'Delete server…', icon: <Trash2 size={15} />, destructive: true, onSelect: openDelete }
        ]} /></div>
      </div></div>
      <nav className={styles.tabs} aria-label={`${server.name} navigation`}>{tabs.filter(item => tabAvailable(server, item.id)).map(item => <button className={styles.tab} key={item.id} data-selected={tab === item.id} aria-current={tab === item.id ? 'page' : undefined} onClick={() => navigate(() => runMeasuredNavigation(`server-tab-${item.id}`, () => { setMenuOpen(false); setTab(item.id); }))}><item.icon size={14} />{item.label}</button>)}</nav>
    </section>
    <div className={styles.content}>
      <ServerStartupStatus server={server} onConsole={() => setTab('console')} />
      {!scopedSnapshotReady ? (showColdOpening ? <section className={styles.panel} role="status"><EmptyState title={`Opening ${server.name}`} detail="Waiting for authoritative data from this server. Previous server details are not carried across the switch." /></section> : <div className={styles.selectionPlaceholder} aria-hidden="true" />) : <>
        {!detailsReady && <div className={styles.sectionLoading} role="status">Refreshing this server's remaining details in the background…</div>}
        {tab === 'overview' && <Overview server={server} onTab={setTab} onSettings={openSettings} onOpenHelp={onOpenHelp} />}
        {detailsReady && tab === 'console' && <ConsolePage server={server} />}
        {detailsReady && tab === 'players' && <PlayersPage server={server} />}
        {detailsReady && tab === 'files' && <FilesPage server={server} />}
        {detailsReady && tab === 'content' && <ContentPage server={server} onHelp={onOpenHelp} />}
        {detailsReady && tab === 'backups' && <BackupsPage server={server} />}
        {detailsReady && tab === 'versions' && <VersionsPage server={server} />}
        {detailsReady && tab === 'settings' && <ServerSettingsPage key={server.id} server={server} initialCategory={settingsCategory} onHelp={onOpenHelp} />}
      </>}
    </div>
    {scopedSnapshotReady && <ShareDialog open={shareOpen} onClose={closeShare} server={server} connectivity={snapshot.connectivity?.serverId === server.id ? snapshot.connectivity : null} onManage={() => { closeShare(); openSettings('Connectivity'); }} />}
    {scopedSnapshotReady && <DeleteServerDialog open={deleteOpen} preflight={deletePreflight} server={server} onClose={() => setDeleteOpen(false)} />}
  </div>;
}

function DeleteServerDialog({ open, preflight, server, onClose }: {
  open: boolean; preflight: ServerDeletionPreflight | null; server: ServerSummary; onClose: () => void;
}) {
  const command = useAppStore(state => state.command);
  const busy = useAppStore(state => state.busy);
  const [mode, setMode] = useState<ServerDeletionMode>('MoveToRecovery');
  const [confirmation, setConfirmation] = useState('');
  const [worldAcknowledged, setWorldAcknowledged] = useState(false);
  const [backupsAcknowledged, setBackupsAcknowledged] = useState(false);
  useEffect(() => {
    if (!open || !preflight) return;
    setMode(preflight.ownershipProven ? 'MoveToRecovery' : 'RemoveFromChunkPilot');
    setConfirmation(''); setWorldAcknowledged(false); setBackupsAcknowledged(false);
  }, [open, preflight?.token]);
  const permanentReady = confirmation === server.name && worldAcknowledged && backupsAcknowledged;
  const canSubmit = preflight && preflight.serverId === server.id && !busy.has('servers.delete') &&
    (mode === 'RemoveFromChunkPilot' || preflight.ownershipProven) &&
    (mode !== 'Permanent' || permanentReady) && !preflight.firewallRemovalRequired;
  const submit = () => {
    if (!preflight || !canSubmit) return;
    void command('servers.delete', {
      serverId: server.id, preflightToken: preflight.token, mode,
      confirmationName: confirmation,
      acknowledgeWorldDeletion: worldAcknowledged,
      acknowledgeManagedBackupDeletion: backupsAcknowledged
    }).then(onClose);
  };
  const createManagedCopy = () => {
    if (!preflight?.canCreateManagedCopy || preflight.serverId !== server.id || busy.has('servers.createManagedCopy')) return;
    void command('servers.createManagedCopy', {
      serverId: server.id,
      preflightToken: preflight.token
    }).then(onClose);
  };
  return <Dialog open={open} title={`Delete ${server.name}?`} wide onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="danger" disabled={!canSubmit} icon={<Trash2 size={14} />} onClick={submit}>{mode === 'Permanent' ? 'Permanently delete' : mode === 'MoveToRecovery' ? 'Move to Recovery' : 'Remove from ChunkPilot'}</Button></>}>
    {!preflight ? <div className={styles.deletionLoading}>Reviewing ownership, operations, schedules, backups, and networking…</div> : <div className={styles.deletionDialog}>
      <div className={styles.deletionSummary}><div><span>Server</span><strong>{preflight.serverName}</strong></div><div><span>Platform</span><strong>{preflight.platform} {preflight.version}</strong></div><div><span>State</span><strong>{preflight.state}</strong></div><div><span>Active schedules</span><strong>{preflight.activeScheduleCount}</strong></div><div><span>Backups</span><strong>{preflight.backupCount}</strong></div><div><span>Internet sharing</span><strong>{preflight.internetSharingConfigured ? 'Configured' : 'Not active'}</strong></div></div>
      <div className={styles.deletionPaths}><span>Server root</span><code>{preflight.managedRoot}</code><span>World location</span><code>{preflight.worldLocation}</code></div>
      <div className={styles.ownershipEvidence}>
        <strong>{preflight.ownershipProven ? 'Deletion ownership proven' : 'Ownership is uncertain'}</strong>
        <p>{preflight.ownershipDetail}</p>
        <details><summary>Ownership evidence</summary>{preflight.ownershipEvidence.map(item => <div key={item.code} data-satisfied={item.satisfied}><span>{item.satisfied ? 'Proven' : 'Not proven'}</span><p>{item.detail}</p></div>)}</details>
        {!preflight.ownershipProven && preflight.canCreateManagedCopy && <div className={styles.managedCopyAction}><div><strong>Create a verified managed copy</strong><p>ChunkPilot copies and verifies every file into a new owned folder, then transfers this registration. The original folder is never changed or claimed.</p></div><Button variant="primary" disabled={busy.has('servers.createManagedCopy')} onClick={createManagedCopy}>{busy.has('servers.createManagedCopy') ? 'Copying…' : 'Create managed copy'}</Button></div>}
      </div>
      {preflight.blockers.length > 0 && <div className={styles.deletionBlockers}><strong>Needs attention</strong>{preflight.blockers.map(item => <p key={item}>{item}</p>)}</div>}
      <div className={styles.deletionModes} role="radiogroup" aria-label="Deletion method">
        <button role="radio" aria-checked={mode === 'MoveToRecovery'} disabled={!preflight.ownershipProven} onClick={() => setMode('MoveToRecovery')}><span><strong>Move to Recovery — recommended</strong><small>Stops the server, withdraws owned Internet access, disables schedules, and moves owned data to a recoverable folder.</small></span></button>
        <button role="radio" aria-checked={mode === 'RemoveFromChunkPilot'} onClick={() => setMode('RemoveFromChunkPilot')}><span><strong>Remove from ChunkPilot</strong><small>Removes management state only. Source folders, worlds, and backup files are left unchanged.</small></span></button>
        <button role="radio" aria-checked={mode === 'Permanent'} disabled={!preflight.ownershipProven} onClick={() => setMode('Permanent')}><span><strong>Permanently delete</strong><small>Available only for marker-proven ChunkPilot-managed data. External or ownership-uncertain paths are never deleted.</small></span></button>
      </div>
      {preflight.firewallRemovalRequired && <div className={styles.deletionBlockers}><strong>Windows Firewall access must be removed first</strong><p>Open Connectivity, remove the exact ChunkPilot-owned rule, then review deletion again. The server remains registered until Windows confirms removal.</p></div>}
      {preflight.protectedExternalPaths.length > 0 && <div className={styles.deletionProtected}><strong>Protected external paths</strong>{preflight.protectedExternalPaths.map(path => <code key={path}>{path}</code>)}</div>}
      {mode === 'Permanent' && <div className={styles.permanentConfirmation}><label><span>Type <strong>{server.name}</strong></span><TextInput value={confirmation} onChange={event => setConfirmation(event.target.value)} /></label><label><input type="checkbox" checked={worldAcknowledged} onChange={event => setWorldAcknowledged(event.target.checked)} /> Permanently delete the marker-proven world inside this server root.</label><label><input type="checkbox" checked={backupsAcknowledged} onChange={event => setBackupsAcknowledged(event.target.checked)} /> Permanently delete the {preflight.managedBackupPaths.length} managed backup files listed by ChunkPilot.</label></div>}
    </div>}
  </Dialog>;
}

function ShareDialog({ open, onClose, server, connectivity, onManage }: {
  open: boolean; onClose: () => void; server: ServerSummary; connectivity: ConnectivitySnapshot | null; onManage: () => void;
}) {
  return <Dialog open={open} title={`Share ${server.name}`} wide onClose={onClose} footer={<Button variant="primary" onClick={onManage}>Manage connectivity</Button>}>
    {connectivity ? <div className={styles.shareSheet}>
      <ConnectionSummary server={server} connectivity={connectivity} />
      <p className={styles.shareVersion}>{server.ecosystem} · Minecraft {server.minecraftVersion} · {server.state}</p>
    </div> : <EmptyState title="Connection state unavailable" detail="ChunkPilot has not received authoritative networking state for this server." />}
  </Dialog>;
}

function UpdateInstallDialog({ open, onClose, server, update }: {
  open: boolean; onClose: () => void; server: ServerSummary; update: UpdateSummary;
}) {
  const command = useAppStore(state => state.command);
  const busy = useAppStore(state => state.busy.has('versions.install'));
  const target = update.latestVersionName ?? update.targetVersionId ?? 'selected update';
  const published = update.targetPublishedAt ? new Date(update.targetPublishedAt).toLocaleString() : 'Not provided';
  const compatibility = update.compatibilityReasons?.length ? update.compatibilityReasons : ['No compatibility changes were reported by the provider.'];
  const confirm = () => {
    onClose();
    void command('versions.install', {
      serverId: server.id,
      operationId: crypto.randomUUID(),
      targetVersionId: update.targetVersionId
    });
  };
  return <Dialog open={open} title={`Install ${target}?`} wide onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={busy || !update.targetVersionId} onClick={confirm}>{busy ? 'Starting…' : 'Install update'}</Button></>}>
    <div className={styles.updateProposal}>
      <dl>
        <div><dt>Server</dt><dd>{server.name}</dd></div>
        <div><dt>Installed</dt><dd>{update.installedVersionName ?? 'Unavailable'}</dd></div>
        <div><dt>Target</dt><dd>{target}</dd></div>
        <div><dt>Provider</dt><dd>{update.provider ?? 'Unavailable'}</dd></div>
        <div><dt>Published</dt><dd>{published}</dd></div>
        <div><dt>Download</dt><dd>{bytes(update.downloadSizeBytes ?? null)}</dd></div>
        <div><dt>Minecraft</dt><dd>{update.minecraftVersion ?? server.minecraftVersion}</dd></div>
        <div><dt>Platform</dt><dd>{update.loader ?? server.ecosystem}{update.loaderVersion ? ` ${update.loaderVersion}` : ''}</dd></div>
      </dl>
      <section><strong>Compatibility</strong><ul>{compatibility.map(reason => <li key={reason}>{reason}</li>)}</ul></section>
      <p>ChunkPilot will save and stop the owned process when needed, create and verify a rollback snapshot, stage and verify the package, switch atomically, start for validation, and roll back if activation fails.</p>
    </div>
  </Dialog>;
}

function MigrationReviewDialog({ open, onClose, server, review }: {
  open: boolean; onClose: () => void; server: ServerSummary; review: UpdateMigrationReview;
}) {
  const command = useAppStore(state => state.command);
  const busy = useAppStore(state => state.busy.has('versions.install'));
  const [resolutions, setResolutions] = useState<Record<string, MigrationResolutionChoice>>({});
  useEffect(() => setResolutions({}), [review.reviewOperationId]);
  const ready = review.canResolve && review.conflicts.every(path => Boolean(resolutions[path]));
  const submit = () => {
    if (!ready) return;
    onClose();
    void command('versions.install', {
      serverId: server.id,
      operationId: crypto.randomUUID(),
      targetVersionId: review.targetVersionId,
      reviewedOperationId: review.reviewOperationId,
      confirmedMigrationWarnings: true,
      migrationResolutions: resolutions
    });
  };
  return <Dialog open={open} title={`Review ${review.conflictCount} update conflict${review.conflictCount === 1 ? '' : 's'}`} wide onClose={onClose} footer={<><Button onClick={onClose}>Review later</Button><Button variant="primary" disabled={busy || !ready} onClick={submit}>{busy ? 'Starting…' : 'Continue update'}</Button></>}>
    <div className={styles.migrationReview}>
      <p>{review.detail}</p>
      <div className={styles.migrationSummary}><span><strong>{review.conflictCount}</strong> decisions required</span><span><strong>{review.changeCount}</strong> planned file changes</span></div>
      {!review.canResolve && <div className={styles.migrationBlocked} role="alert">This review cannot be submitted in the WebUI. No active server files were switched.</div>}
      <div className={styles.migrationConflicts}>{review.conflicts.map(path => {
        const change = review.changes.find(item => item.relativePath.toLowerCase() === path.toLowerCase());
        return <label key={path} className={styles.migrationConflict}>
          <span><code>{path}</code><small>{change?.reason ?? 'This path requires an explicit migration decision.'}</small></span>
          <SelectInput aria-label={`Decision for ${path}`} value={resolutions[path] ?? ''} disabled={!review.canResolve || busy} onChange={event => setResolutions(current => ({ ...current, [path]: event.target.value as MigrationResolutionChoice }))}>
            <option value="">Choose…</option><option value="KeepOld">Keep installed copy</option><option value="NewBaseline">Use new pack</option>
          </SelectInput>
        </label>;
      })}</div>
      {review.changes.length > review.conflicts.length && <details className={styles.migrationChanges}><summary>Review the other planned changes ({review.changes.length - review.conflicts.length}{review.truncated ? '+' : ''})</summary><ul>{review.changes.filter(change => !change.requiresResolution).map(change => <li key={change.relativePath}><code>{change.relativePath}</code><span>{change.change} · {change.reason}</span></li>)}</ul></details>}
    </div>
  </Dialog>;
}

const performanceCopy = {
  Running: { status: 'Current session · 15 min', detail: 'ChunkPilot is waiting for enough real samples.' },
  Stopped: { status: 'Server stopped', detail: 'Start the server to collect performance data.' },
  Starting: { status: 'Server starting', detail: 'Waiting for the server to become ready and report real samples.' },
  Restarting: { status: 'Server restarting', detail: 'Waiting for the restart to finish and real samples to arrive.' },
  Stopping: { status: 'Server stopping', detail: 'No performance samples are available while the server stops.' },
  Crashed: { status: 'Server crashed', detail: 'The server exited unexpectedly. Review the console before starting it again.' },
  Unresponsive: { status: 'Server unresponsive', detail: 'The server is not responding; no performance samples are available.' },
  Saving: { status: 'Server saving', detail: 'No performance samples are available during this operation.' },
  BackingUp: { status: 'Backup in progress', detail: 'No performance samples are available during this operation.' },
  Restoring: { status: 'Restore in progress', detail: 'No performance samples are available during this operation.' },
  Unknown: { status: 'Server state unknown', detail: 'ChunkPilot has not confirmed the server state or received enough real samples.' }
} satisfies Record<ServerSummary['state'], { status: string; detail: string }>;

function Overview({ server, onTab, onSettings, onOpenHelp }: { server: ServerSummary; onTab: (tab: Tab) => void; onSettings: (category: string) => void; onOpenHelp: (articleId: string) => void }) {
  const snapshot = useAppStore(state => state.snapshot)!;
  const empty = server.cpuPercent == null || server.samples.length < 2;
  const performanceState = performanceCopy[server.state];
  const crashed = server.state === 'Crashed';
  const hasDiagnosis = crashed && !!server.crashAnalysis && empty;
  const connectivity = snapshot.connectivity?.serverId === server.id ? snapshot.connectivity : null;
  const memoryPercent = server.memoryBytes == null || !server.maximumMemoryBytes ? null : server.memoryBytes / server.maximumMemoryBytes * 100;
  return <>
    <ServerHealthPanel server={server} issues={snapshot.issues.filter(issue => issue.serverId === server.id)} onTab={onTab} onSettings={onSettings} onOpenHelp={onOpenHelp} />
    <div className={styles.overviewWorkbench} data-empty={empty}>
      <section className={styles.performanceSurface}>
        <ServerScan key={`${server.id}:${server.state}:${server.port}`} server={server} onHelp={onOpenHelp} status={hasDiagnosis ? undefined : performanceState.status} />
        {!hasDiagnosis && (empty ? <div className={styles.performanceIdle}>
          <strong>No performance data</strong><span>{performanceState.detail}</span>
        </div> : <div className={styles.performance}><div className={styles.performanceHead}><strong>{server.cpuPercent!.toFixed(1)}%</strong><span>CPU now · {bytes(server.memoryBytes)} memory</span></div><Sparkline values={server.samples.map(sample => sample.cpuPercent)} /><div className={styles.resourceBar}><span>Memory</span><i><b style={{ width: `${Math.min(100, memoryPercent ?? 0)}%` }} /></i><strong>{memoryPercent == null ? 'Unavailable' : `${memoryPercent.toFixed(0)}%`}</strong></div></div>)}
      </section>
      <aside className={styles.statusRail}>
        <button className={styles.statusItem} onClick={() => onSettings('Connectivity')}>
          <span><Wifi size={15} />Connection</span>
          <strong>{crashed ? 'Offline' : server.connection?.serverId === server.id ? ({ computer: 'This computer', home: 'Home network', internet: 'Internet' } as const)[server.connection.audience] : 'Not available'}</strong>
          {!crashed && <span className="sr-only">See How to join for current access.</span>}
        </button>
        {server.capabilities.players && <button className={styles.statusItem} onClick={() => onTab('players')}>
          <span><Users size={15} />Players</span>
          <strong>{server.playersOnline == null ? 'Unknown' : `${server.playersOnline}${server.playersMaximum == null ? '' : ` of ${server.playersMaximum}`} online`}</strong>
          {server.playersOnline == null && <span className="sr-only">{server.state === 'Stopped' ? 'Live count unavailable while stopped.' : 'No current count reported.'}</span>}
        </button>}
        {server.capabilities.backups && <button className={styles.statusItem} onClick={() => onTab('backups')}>
          <span><ShieldCheck size={15} />Last backup</span>
          <strong>{server.lastBackupAt ? new Date(server.lastBackupAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short', hour12: true }) : 'Backup not confirmed'}</strong>
        </button>}
        {server.capabilities.versions && <button className={styles.statusItem} onClick={() => onTab('versions')}>
          <span><History size={15} />Version</span>
          <strong>{server.gameKind === 'Minecraft' ? <>{server.ecosystem} {server.minecraftVersion}{server.loaderVersion && ` · ${server.loaderVersion}`}</> : server.gameKind}</strong>
        </button>}
      </aside>
    </div>
    {(!crashed || server.capabilities.console) && <div className={styles.overviewLower}>
      {!crashed && <section className={styles.panel}><PanelTitle title="How to join" /><div className={styles.connectionPanel}><ConnectionSummary server={server} connectivity={connectivity} compact onManage={() => onSettings('Connectivity')} /></div>
        <LocalCheck key={`${server.id}:${server.state}:${server.port}`} server={server} onHelp={onOpenHelp} onNetwork={() => onSettings('Connectivity')} />
      </section>}
      {server.capabilities.console && <section className={styles.panel}>
        <PanelTitle title="Recent console" action={<Button variant="subtle" onClick={() => onTab('console')}>Open console</Button>} />
        <details className={styles.logPreview}>
          <summary>Show latest messages</summary>
          <div className={styles.consolePreview}>{snapshot.console.length ? snapshot.console.slice(-7).map(line =>
            <div key={line.sequence}><span>{new Date(line.timestamp).toLocaleTimeString()} </span>{line.text}</div>
          ) : <p>No console output is available.</p>}</div>
        </details>
      </section>}
    </div>}
  </>;
}

function ServerHealthPanel({ server, issues, onTab, onSettings, onOpenHelp }: {
  server: ServerSummary;
  issues: ServerHealthIssue[];
  onTab: (tab: Tab) => void;
  onSettings: (category: string) => void;
  onOpenHelp: (articleId: string) => void;
}) {
  const [, refresh] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const active = issues.filter(issue => window.localStorage.getItem(healthDismissalKey(issue)) !== 'dismissed');
  if (!active.length) return null;
  return <section className={styles.healthIssues} aria-label={`Current issues for ${server.name}`}>
    {(expanded ? active : active.slice(0, 2)).map(issue => {
      const report = issue.issueId.startsWith('crash:') ? server.crashAnalysis : null;
      return <article key={`${issue.issueId}:${issue.evidenceFingerprint}`} data-heap={report?.code === 'java.memory' || undefined} data-severity={issue.severity}>
        <div className={styles.issueCopy}>
          <h2><CircleAlert size={18} aria-hidden="true" />{issue.title}</h2>
          <p>{issue.summary}</p>
          <div className={styles.issueActions}>
            {issue.articleId === 'port-binding-failed' && server.gameKind === 'Minecraft' &&
              <Button variant="primary" onClick={() => onSettings('General')}>Review server port</Button>}
            {report && <CrashAnalysisPanel server={server} onConsole={() => onTab('console')} />}
            <Button variant={report ? 'subtle' : 'primary'} onClick={() => onOpenHelp(issue.articleId)}>Troubleshoot</Button>
            {!report && issue.primaryAction === 'openConnectivity' && <Button onClick={() => onSettings('Connectivity')}>Open networking</Button>}
            {!report && server.capabilities.console && issue.primaryAction === 'openConsole' && <Button onClick={() => onTab('console')}>Open console</Button>}
          </div>
          {issue.evidenceSummary && issue.evidenceSummary !== issue.summary && <details>
            <summary>Technical details</summary><small>Evidence: {issue.evidenceSummary}</small>
          </details>}
        </div>
        {report && <HeapRepair key={report.reportId} report={report} server={server} onResources={() => onSettings('Resources')} />}
        {issue.dismissible && <div className={styles.dismissIssue}>
          <IconButton label={`Dismiss ${issue.title}`} onClick={() => {
            window.localStorage.setItem(healthDismissalKey(issue), 'dismissed'); refresh(value => value + 1);
          }}><X size={15} /></IconButton>
        </div>}
      </article>;
    })}
    {active.length > 2 && <Button variant="subtle" onClick={() => setExpanded(!expanded)}>
      {expanded ? 'Show fewer issues' : `Show all ${active.length} issues`}
    </Button>}
  </section>;
}

function healthDismissalKey(issue: ServerHealthIssue) {
  return `chunkpilot.health.dismissed.${issue.serverId}.${issue.issueId}.${issue.evidenceFingerprint}`;
}

function CrashAnalysisPanel({ server, onConsole }: { server: ServerSummary; onConsole: () => void }) {
  const command = useAppStore(state => state.command);
  const busy = useAppStore(state => state.busy);
  const [open, setOpen] = useState(() => new URLSearchParams(window.location.search).get('mode') === 'crash-details');
  const report = server.crashAnalysis!;
  const confidence = report.confidence.replace(/([a-z])([A-Z])/g, '$1 $2');
  const canRetry = server.state === 'Crashed' || server.state === 'Stopped';
  return <>
    <Button variant={report.memoryOffer || report.code === 'port.conflict' ? 'subtle' : 'primary'} onClick={() => setOpen(true)}>View analysis</Button>
    <Dialog open={open} wide title="Crash analysis" onClose={() => setOpen(false)} footer={<>
      {server.capabilities.console && <Button onClick={() => { setOpen(false); onConsole(); }}>Open console</Button>}
      <Button disabled={busy.has('diagnostics.bundle')} onClick={() => void command('diagnostics.bundle', { serverId: server.id }).catch(() => undefined)}>Create support bundle</Button>
      <Button variant="primary" disabled={!canRetry || busy.has('servers.start')} onClick={() => { setOpen(false); void command('servers.start', { serverId: server.id }); }}>Retry start</Button>
    </>}>
      <div className={styles.crashDetails}>
        <section><h3>{report.title}</h3><p>{report.summary}</p></section>
        <section><h3>Recommended next steps</h3>{report.recommendedSteps.length ? <ol className={styles.crashSteps}>{report.recommendedSteps.map(step => <li key={step}>{step}</li>)}</ol> : <p>Review the console and local logs before retrying. ChunkPilot did not identify a safe automatic repair.</p>}</section>
        <details className={styles.analysisDetails}>
          <summary>Technical details and log excerpts</summary>
          <div className={styles.crashDetailGrid}>
            <Detail label="Confidence" value={confidence} />
            <Detail label="Exit code" value={report.exitCode == null ? 'Unavailable' : String(report.exitCode)} />
            <Detail label="Server" value={report.serverIdentity} />
            <Detail label="Runtime" value={report.runtimeIdentity} />
            <Detail label="Reached readiness" value={report.reachedReadiness ? 'Yes' : 'No'} />
            <Detail label="Active operation" value={report.activeOperation ?? 'None recorded'} />
          </div>
          <section><header><h3>Local evidence</h3><Button variant="subtle" onClick={() => void command('diagnostics.openLogs', { serverId: server.id })}>Open logs</Button></header>
            {report.evidence.length ? <div className={styles.crashEvidence}>{report.evidence.map(item => <div key={`${item.source}:${item.excerpt}`}><span>{item.source}</span><code>{item.excerpt}</code></div>)}</div> : <p>No bounded log excerpt identified a reliable cause.</p>}
          </section>
        </details>
      </div>
    </Dialog>
  </>;
}

function ConsolePage({ server }: { server: ServerSummary }) {
  const snapshot = useAppStore(state => state.snapshot)!; const command = useAppStore(state => state.command);
  const [search, setSearch] = useState(''); const [entry, setEntry] = useState('');
  const [wrap, setWrap] = useState(() => {
    const mode = new URLSearchParams(window.location.search).get('mode');
    return mode === 'console-wrapped' || (mode !== 'console-unwrapped' && window.localStorage.getItem('chunkpilot.console.wrap') !== 'false');
  });
  const lines = useMemo(() => {
    if (!search) return snapshot.console;
    const needle = search.toLowerCase();
    return snapshot.console.filter(line => line.text.toLowerCase().includes(needle));
  }, [snapshot.console, search]);
  const parentRef = useRef<HTMLDivElement>(null); const virtual = useVirtualizer({ count: lines.length, getScrollElement: () => parentRef.current, estimateSize: () => wrap ? 36 : 24, measureElement: measureConsoleRow, overscan: 18 });
  const { following: follow, scheduleFollow, toggleFollow, observeScroll, pauseForUser } = useConsoleFollow(() => {
    if (lines.length) virtual.scrollToIndex(lines.length - 1, { align: 'end' });
  });
  const touchY = useRef<number | null>(null);
  const totalSize = virtual.getTotalSize();
  const latestSequence = lines.at(-1)?.sequence;
  const measureRow = useCallback((element: HTMLDivElement | null) => {
    if (!element || !wrap) return;
    scheduleFollow();
    virtual.measureElement(element);
    const index = Number(element.dataset.index);
    if (!Number.isInteger(index)) return;
    requestAnimationFrame(() => {
      if (element.isConnected) { scheduleFollow(); virtual.resizeItem(index, measureConsoleRow(element)); }
    });
  }, [virtual, wrap, scheduleFollow]);
  useEffect(() => { window.localStorage.setItem('chunkpilot.console.wrap', String(wrap)); virtual.measure(); }, [wrap, virtual]);
  useEffect(() => {
    const viewport = parentRef.current;
    if (!wrap || !viewport || typeof ResizeObserver === 'undefined') return;
    let frame = 0;
    const resizeVisibleRows = () => {
      scheduleFollow();
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => viewport.querySelectorAll<HTMLDivElement>('[data-index][data-wrap="true"]').forEach(element => {
        const index = Number(element.dataset.index);
        if (Number.isInteger(index)) virtual.resizeItem(index, measureConsoleRow(element));
      }));
    };
    const observer = new ResizeObserver(resizeVisibleRows);
    observer.observe(viewport);
    resizeVisibleRows();
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [wrap, virtual, scheduleFollow]);
  useEffect(scheduleFollow, [lines.length, latestSequence, totalSize, follow, wrap, scheduleFollow]);
  const sending = useAppStore(state => state.busy.has('console.send'));
  const send = async () => {
    const value = entry.trim();
    if (!value || sending || server.state !== 'Running') return;
    try {
      await command('console.send', { serverId: server.id, command: value });
      setEntry(current => current === entry ? '' : current);
    } catch {
      // The store displays the bridge error. Keep the draft available for correction.
    }
  };
  return <section className={styles.consolePage}><div className={styles.consoleToolbar}><SearchInput value={search} onChange={event => setSearch(event.target.value)} placeholder="Search console" aria-label="Search console" /><StatusBadge tone={server.state === 'Running' ? 'success' : 'neutral'}>{server.state}</StatusBadge><span /><label className={styles.wrapToggle}><input type="checkbox" checked={wrap} onChange={event => setWrap(event.target.checked)} />Wrap long lines</label><Button variant="subtle" aria-label={follow ? 'Pause following console' : 'Resume following console'} aria-pressed={follow} onClick={toggleFollow}>{follow ? 'Following' : 'Paused'}</Button></div><div className={styles.consoleViewport} data-wrap={wrap} ref={parentRef} role="region" aria-label="Console output" tabIndex={0} onPointerDown={event => { if (event.button === 0) pauseForUser(); }} onScroll={event => observeScroll(event.currentTarget)} onWheel={event => { if (event.deltaY < 0) pauseForUser(); }} onKeyDown={event => { if (['ArrowUp', 'PageUp', 'Home'].includes(event.key) || event.key === ' ' && event.shiftKey) pauseForUser(); }} onTouchStart={event => { touchY.current = event.touches[0]?.clientY ?? null; }} onTouchMove={event => { const next = event.touches[0]?.clientY; if (next != null && touchY.current != null && next > touchY.current) pauseForUser(); touchY.current = next ?? null; }} onTouchEnd={() => { touchY.current = null; }}>
      {!lines.length && <div className={styles.consoleEmpty} role="status">
        {search ? <>No matching console lines<Button variant="subtle" onClick={() => setSearch('')}>Clear search</Button></> : 'No console output yet'}
      </div>}
      <div style={{ height: totalSize, position: 'relative' }}>{virtual.getVirtualItems().map(row => { const line = lines[row.index]; const level = line.stream.toUpperCase(); return <div key={line.sequence} ref={wrap ? measureRow : undefined} data-index={row.index} data-wrap={wrap} className={styles.consoleLine} style={{ ...(wrap ? {} : { height: row.size }), transform: `translateY(${row.start}px)` }}><span className={styles.consoleTime}>{new Date(line.timestamp).toLocaleTimeString()}</span><span className={styles.consoleLevel} data-level={level}>{level}</span><span className={styles.consoleText}>{line.text}</span></div>; })}</div></div>
    <form className={styles.commandBar} onSubmit={event => { event.preventDefault(); void send(); }}>
      <TextInput value={entry} onChange={event => setEntry(event.target.value)} placeholder={server.state === 'Running' ? 'Enter a server command' : 'Start the server to send commands'} disabled={server.state !== 'Running'} aria-label="Server command" />
      <Button variant="primary" icon={<Send size={14} />} disabled={sending || server.state !== 'Running' || !entry.trim()}>Send</Button>
    </form>
  </section>;
}

function PlayersPage({ server }: { server: ServerSummary }) {
  const snapshot = useAppStore(state => state.snapshot)!; const command = useAppStore(state => state.command); const busy = useAppStore(state => state.busy); const [search, setSearch] = useState('');
  const [playerPage, setPlayerPage] = useState(0);
  const [newPlayer, setNewPlayer] = useState('');
  const [pending, setPending] = useState<{ player: string; action: string; label: string; detail: string } | null>(null);
  const matchingPlayers = useMemo(() => {
    const needle = search.toLowerCase();
    return snapshot.players.filter(player => player.name.toLowerCase().includes(needle));
  }, [snapshot.players, search]);
  const pageCount = Math.max(1, Math.ceil(matchingPlayers.length / 50));
  const activePage = Math.min(playerPage, pageCount - 1);
  const firstPlayer = activePage * 50;
  const players = matchingPlayers.slice(firstPlayer, firstPlayer + 50);
  const access = snapshot.playerAccess?.serverId === server.id ? snapshot.playerAccess : null;
  const canModerate = Boolean(access && (access.serverRunning && server.state === 'Running' ||
    access.canManageWhileStopped && server.state === 'Stopped')) &&
    !busy.has('players.moderate') && !busy.has('players.addAllowlist');
  const moderate = (playerName: string, action: string) => void command('players.moderate', { serverId: server.id, playerName, action });
  const setWhitelist = (enabled: boolean) => void command('players.setWhitelist', { serverId: server.id, enabled });
  const addAllowlist = () => {
    const playerName = newPlayer.trim();
    if (!canModerate || !access?.supportsAllowlist || !playerName) return;
    void command('players.addAllowlist', { serverId: server.id, playerName })
      .then(() => setNewPlayer(current => current === newPlayer ? '' : current))
      .catch(() => { /* The store displays the failure. Keep the name for retry. */ });
  };
  const confirm = (player: string, action: string, label: string, detail: string) => setPending({ player, action, label, detail });
  const evidence = server.playerStatus?.detail ?? 'ChunkPilot has not received player-status evidence for this server yet.';
  const emptyTitle = snapshot.players.length ? 'No matching players' : server.playersOnline === 0 && server.playerStatus?.exact ? 'No players are online or known yet' : 'Player information unavailable';
  const emptyDetail = snapshot.players.length ? 'Try a different player name.' : server.state !== 'Running' ? 'Start the server to refresh live player status. Saved whitelist, operator, and ban records remain visible when available.' : evidence;
  return <div className={styles.playerWorkspace}>
    <section className={styles.playerSummary}>
      <div><span>Online now</span><strong>{server.playersOnline == null ? 'Unknown' : server.playersMaximum == null ? server.playersOnline : `${server.playersOnline} / ${server.playersMaximum}`}</strong><details><summary>Count source</summary><small>{evidence}</small></details></div>
      <div><div className={styles.playerSummaryHeading}><span>Whitelist</span>{access?.supportsAllowlist && <Switch checked={access.whitelistEnabled} label={access.whitelistEnabled ? 'Turn whitelist off' : 'Turn whitelist on'} disabled={!canModerate || busy.has('players.setWhitelist')} onClick={() => setWhitelist(!access.whitelistEnabled)} />}</div><strong>{access ? access.whitelistEnabled ? 'On' : 'Off' : 'Unavailable'}</strong><small>{access?.supportsAllowlist ? server.state === 'Running' ? 'Changes apply immediately.' : 'Changes apply the next time the server starts.' : 'Support has not been confirmed for this server.'}</small></div>
      <div><span>Management</span><strong>{canModerate ? server.state === 'Stopped' ? 'Saved access available' : 'Available' : server.state === 'Running' ? 'Unavailable' : 'Not available in this state'}</strong>{(!canModerate || access?.accessAvailabilityDetail) && <small>{access?.accessAvailabilityDetail || (access?.capabilityKnown ? 'Manage access from the player list.' : 'ChunkPilot is still identifying this imported server.')}</small>}</div>
    </section>
    <section className={styles.panel}>
      <div className={styles.playerToolbar}><SearchInput value={search} onChange={event => { setSearch(event.target.value); setPlayerPage(0); }} placeholder="Search players" aria-label="Search players" />{access?.supportsAllowlist && <form onSubmit={event => { event.preventDefault(); addAllowlist(); }}><TextInput value={newPlayer} maxLength={16} onChange={event => setNewPlayer(event.target.value)} placeholder="Minecraft player name" aria-label="Minecraft player name" /><Button variant="primary" disabled={!canModerate || !newPlayer.trim() || busy.has('players.addAllowlist')}>{busy.has('players.addAllowlist') ? 'Adding…' : 'Add to whitelist'}</Button></form>}</div>
      {matchingPlayers.length > 50 && <div className={styles.pathBar}><span role="status">Showing {firstPlayer + 1}–{Math.min(firstPlayer + 50, matchingPlayers.length)} of {matchingPlayers.length.toLocaleString()} players</span><div className={page.actions}><Button variant="subtle" disabled={activePage === 0} onClick={() => setPlayerPage(activePage - 1)}>Previous players</Button><Button variant="subtle" disabled={activePage >= pageCount - 1} onClick={() => setPlayerPage(activePage + 1)}>Next players</Button></div></div>}
      {access?.error && <div className={styles.playerError} role="alert">{access.error}</div>}
      {players.length ? <table className={styles.table}><thead><tr><th>Player</th><th>Status</th><th>Whitelist</th><th>Role</th><th aria-label="Actions" /></tr></thead><tbody>{players.map(player => <tr key={player.name}><td><PlayerIdentity serverId={server.id} player={player} /></td><td><StatusBadge tone={player.banned ? 'danger' : player.online ? 'success' : 'neutral'}>{player.banned ? 'Banned' : player.online ? 'Online' : 'Known player'}</StatusBadge></td><td>{player.allowlisted ? 'Whitelisted' : 'Not whitelisted'}</td><td>{player.operator ? 'Operator' : 'Player'}</td><td><div className={styles.tableActions}>{access?.supportsAllowlist && <Button variant="subtle" disabled={!canModerate} onClick={() => player.allowlisted ? confirm(player.name, 'RemoveFromWhitelist', 'Remove from whitelist', `${player.name} will no longer be able to join a whitelist-only server.`) : moderate(player.name, 'AddToWhitelist')}>{player.allowlisted ? 'Remove from whitelist' : 'Add to whitelist'}</Button>}<ActionMenu label={`Moderation actions for ${player.name}`} trigger={<MoreHorizontal size={16} />} items={[
        ...(access?.supportsOperators ? [{ label: player.operator ? 'Remove operator' : 'Make operator', icon: <ShieldCheck size={15} />, disabled: !canModerate, onSelect: () => player.operator ? confirm(player.name, 'RemoveOperator', 'Remove operator', `${player.name} will lose operator permissions.`) : moderate(player.name, 'GrantOperator') }] : []),
        ...(player.online && access?.serverRunning && server.state === 'Running' ? [{ label: 'Kick', icon: <Square size={13} />, disabled: !canModerate, onSelect: () => confirm(player.name, 'Kick', 'Kick player', `${player.name} will be disconnected from the running server.`) }] : []),
        ...(access?.supportsPlayerBans ? [{ label: player.banned ? 'Pardon' : 'Ban', icon: player.banned ? <Check size={15} /> : <Trash2 size={15} />, disabled: !canModerate, destructive: !player.banned, onSelect: () => player.banned ? moderate(player.name, 'Pardon') : confirm(player.name, 'Ban', 'Ban player', `${player.name} will be banned and disconnected.`) }] : [])
      ]} /></div></td></tr>)}</tbody></table> : <EmptyState title={emptyTitle} detail={emptyDetail} />}
      <ConfirmDialog open={pending !== null} title={pending?.label ?? ''} detail={pending?.detail ?? ''} confirmLabel={pending?.label ?? 'Confirm'} destructive onCancel={() => setPending(null)} onConfirm={() => { if (pending) moderate(pending.player, pending.action); setPending(null); }} />
    </section>
  </div>;
}

function PlayerIdentity({ serverId, player }: { serverId: string; player: PlayerEntry }) {
  const bridge = useAppStore(state => state.bridge);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  useEffect(() => {
    setImageUrl(null);
    if (!bridge || !player.uuid) return;
    const controller = new AbortController();
    void bridge.request<{ serverId: string; uuid: string; imageUrl: string | null }>(
      'players.head', { serverId, uuid: player.uuid }, controller.signal)
      .then(result => {
        if (!controller.signal.aborted && result.serverId === serverId && result.uuid.toLowerCase() === player.uuid?.toLowerCase())
          setImageUrl(result.imageUrl);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [bridge, player.uuid, serverId]);
  const fallback = player.name.slice(0, 2).toUpperCase();
  return <span className={styles.playerIdentity}><span className={styles.playerHead} aria-hidden="true">{imageUrl ? <img src={imageUrl} alt="" /> : fallback}</span><strong>{player.name}</strong></span>;
}

function FilesPage({ server }: { server: ServerSummary }) {
  const snapshot = useAppStore(state => state.snapshot)!; const command = useAppStore(state => state.command); const [search, setSearch] = useState('');
  const [loaded, setLoaded] = useState<TextFileContent | null>(null); const [draft, setDraft] = useState(''); const [loading, setLoading] = useState('');
  const readGeneration = useRef(0); const saveGeneration = useRef(0);
  const editorRef = useRef<HTMLElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveNote, setSaveNote] = useState('');
  const clearEditor = () => {
    readGeneration.current += 1;
    saveGeneration.current += 1;
    setLoaded(null);
    setDraft('');
    setLoading('');
    setSaving(false);
    setSaveNote('');
  };
  const navigate = useGuardedNavigation();
  const discard = useCallback(() => setDraft(loaded?.content ?? ''), [loaded]);
  useUnsavedChangesGuard(loaded !== null && draft !== loaded.content, discard, 'Your file changes have not been saved.');
  useEffect(() => {
    if (!loaded?.relativePath) return;
    const timer = window.setTimeout(() => {
      editorRef.current?.scrollIntoView?.({ block: 'nearest' });
      editorRef.current?.querySelector('textarea')?.focus({ preventScroll: true });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loaded?.relativePath]);
  useEffect(() => () => { readGeneration.current += 1; saveGeneration.current += 1; }, []);
  const files = snapshot.files.filter(file => file.name.toLowerCase().includes(search.toLowerCase()));
  const open = (file: (typeof files)[number], button: HTMLButtonElement) => navigate(() => {
    opener.current = button;
    clearEditor();
    const generation = readGeneration.current;
    if (file.kind === 'folder') {
      setSearch('');
      void command('files.navigate', { serverId: server.id, relativePath: file.relativePath });
      return;
    }
    if (file.kind !== 'editable') return;
    setLoading(file.relativePath);
    void command<TextFileContent>('files.read', { serverId: server.id, relativePath: file.relativePath })
      .then(value => { if (readGeneration.current === generation) { setLoaded(value); setDraft(value.content); } })
      .catch(() => undefined)
      .finally(() => { if (readGeneration.current === generation) setLoading(''); });
  });
  const save = async () => {
    if (!loaded || saving || draft === loaded.content) return;
    const file = loaded;
    const content = loaded.lineEnding === '\r\n' ? draft.replace(/\r?\n/g, '\r\n') : draft;
    const read = readGeneration.current;
    const request = ++saveGeneration.current;
    const current = () => readGeneration.current === read && saveGeneration.current === request;
    setSaving(true);
    setSaveNote('');
    let written = false;
    try {
      await command('files.write', { serverId: server.id, file: { ...file, content } });
      if (!current()) return;
      written = true;
      // The write returns an acknowledgement. Only adopt a fresh revision if it
      // matches our write, so an intervening edit cannot become our baseline.
      const saved = await command<TextFileContent>('files.read', { serverId: server.id, relativePath: file.relativePath });
      if (!current()) return;
      if (saved.relativePath !== file.relativePath || saved.content !== content || !saved.loadedSha256 ||
          saved.encodingName !== file.encodingName || saved.hasBom !== file.hasBom) {
        setSaveNote('The file changed after saving. Copy your edits and reopen the file to compare.');
        return;
      }
      setLoaded(saved);
      setDraft(latest => latest === draft ? saved.content : latest);
      setSaveNote('Saved');
    } catch {
      if (current()) setSaveNote(written ? 'Saved, but verification failed. Reopen the file to check it.' : 'Save failed. Your edits are still here.');
    } finally {
      if (current()) setSaving(false);
    }
  };
  const parent = snapshot.currentFolder.includes('/') ? snapshot.currentFolder.slice(0, snapshot.currentFolder.lastIndexOf('/')) : '';
  return <div className={styles.fileLayout}>
    <section className={`${styles.panel} ${styles.fileList}`}>
      <div className={styles.pathBar}>
        <div className={page.actions}>
          {snapshot.currentFolder && <Button variant="subtle" onClick={() => navigate(() => {
            clearEditor();
            setSearch('');
            void command('files.navigate', { serverId: server.id, relativePath: parent });
          })}>Up</Button>}
          <code>{snapshot.currentFolder || 'Server folder'}</code>
        </div>
        <div className={page.actions}>
          <SearchInput value={search} onChange={event => setSearch(event.target.value)} placeholder="Search files" aria-label="Search files" />
          <Button icon={<FolderOpen size={14} />} onClick={() => void command('servers.openFolder', { serverId: server.id })}>Explorer</Button>
        </div>
      </div>
      {files.length ? <table className={`${styles.table} ${styles.records}`}>
        <thead><tr><th>Name</th><th>Type</th><th>Size</th><th>Modified</th></tr></thead>
        <tbody>{files.map(file => <tr key={file.relativePath} className={file.relativePath === loaded?.relativePath ? styles.selectedRow : undefined}>
          <td><button className={styles.fileButton} disabled={!['folder', 'editable'].includes(file.kind)} onClick={event => open(file, event.currentTarget)}>
            <span className={page.identity}>{file.kind === 'folder' ? <Folder size={16} color="var(--cp-warning)" /> : <File size={16} />}<strong>{file.name}</strong></span>
          </button></td>
          <td data-label="Type">{file.kind === 'folder' ? 'Folder' : file.kind === 'editable' ? 'Editable text' : file.kind === 'too-large' ? 'Use Explorer' : 'Binary'}</td>
          <td data-label="Size">{file.sizeBytes == null ? <span aria-label="Size not measured">—</span> : bytes(file.sizeBytes)}</td>
          <td data-label="Modified">{file.modifiedAt ? new Date(file.modifiedAt).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short', hour12: true }) : 'Unavailable'}</td>
        </tr>)}</tbody>
      </table> : <EmptyState title="No files to show" detail={search ? 'Try a different filename.' : 'This folder has no visible files.'}
        action={search ? <Button onClick={() => setSearch('')}>Clear search</Button> : undefined} />}
    </section>
    {loaded ? <section ref={editorRef} className={styles.fileEditor} aria-label="File editor">
      <PanelTitle title={loaded.relativePath} action={<div className={page.actions}>
        <span>{loaded.encodingName}{loaded.hasBom && ' · BOM'}</span>
        <IconButton label="Close editor" disabled={saving} onClick={() => navigate(() => {
          clearEditor();
          opener.current?.focus();
        })}><X size={15} /></IconButton>
      </div>} />
      <textarea aria-label={`Edit ${loaded.relativePath}`} value={draft} onChange={event => {
        setDraft(event.target.value);
        setSaveNote('');
      }} spellCheck={false} />
      <footer><span role="status">{saving ? 'Saving…' : draft !== loaded.content && saveNote === 'Saved' ? 'Unsaved changes'
        : saveNote || (draft === loaded.content ? 'No unsaved changes' : 'Unsaved changes')}</span>
        <div className={page.actions}>
          <Button disabled={saving || draft === loaded.content} onClick={() => { discard(); setSaveNote(''); }}>Discard</Button>
          <Button variant="primary" disabled={saving || draft === loaded.content} onClick={() => void save()}>Save file</Button>
        </div>
      </footer>
    </section> : loading ? <p role="status">Loading file</p> : <span className="sr-only">No file selected</span>}
  </div>;
}

function ContentPage({ server, onHelp }: { server: ServerSummary; onHelp: (articleId: string) => void }) {
  const command = useAppStore(state => state.command);
  const kind = server.capabilities.content;
  if (kind === 'unsupported') return null;
  if (kind === 'plugins') return <AddonsPage key={`plugins-${server.id}`} server={server} kind="plugins" />;
  if (kind === 'mods') return <AddonsPage key={`mods-${server.id}`} server={server} kind="mods" />;
  if (kind === 'modpack') return <ModpackPage server={server} />;
  return <section className={styles.panel}>
    <PanelTitle title="World datapacks" action={<Button icon={<FolderOpen size={14} />} onClick={() => void command('servers.openFolder', { serverId: server.id })}>Open server folder</Button>} />
    <div className={styles.datapacks}>
      <p>Open the active world’s <code>datapacks</code> folder to see its packs. Back up the world before changing them.</p>
      <Button variant="subtle" onClick={() => onHelp('world-datapack')}>Troubleshoot datapacks</Button>
    </div>
  </section>;
}

function ModpackPage({ server }: { server: ServerSummary }) {
  const snapshot = useAppStore(state => state.snapshot)!;
  const command = useAppStore(state => state.command);
  const busy = useAppStore(state => state.busy);
  const update = snapshot.update;
  const [showInstall, setShowInstall] = useState(false);
  const [showInventory, setShowInventory] = useState(false);
  const [dismissedReviewId, setDismissedReviewId] = useState<string | null>(null);
  const migrationReview = update?.migrationReview ?? null;
  const pack = server.modpack;
  const identity = pack ? installedPackIdentity(pack) : null;
  const providerUpdates = pack?.provider === 'Modrinth' || pack?.provider === 'CurseForge';
  const updatePresentation = update ? installedPackUpdate(update, providerUpdates) : null;
  const updateAvailable = update?.status.startsWith('Update available') ?? false;
  const canInstallUpdate = Boolean(providerUpdates && updateAvailable && update?.canInstall &&
    update.targetVersionId && update.targetVersionId !== pack?.versionId);
  const versionBusy = ['versions.check', 'versions.install', 'versions.rollback', 'versions.cancel'].some(method => busy.has(method));
  if (!pack || !identity || !update?.sourceLinked || !updatePresentation)
    return <section className={styles.panel}><EmptyState title="Pack details unavailable" detail="Updates are disabled until the installed release can be identified." /></section>;
  const release = update.installedVersionName?.trim() || identity.release;
  return <div className={styles.modpackPage}>
    <section className={styles.modpackOverview}>
      <header className={styles.modpackHeader}>
        <div className={styles.modpackIdentity}>
          <span aria-hidden="true"><Archive size={22} /></span>
          <div><small>{identity.provider}</small><h2>{identity.name}</h2></div>
        </div>
        <div className={`${page.actions} ${styles.modpackActions}`}>
          {providerUpdates && update.cancellable && <Button variant="subtle" disabled={busy.has('versions.cancel')} onClick={() => void command('versions.cancel', { serverId: server.id })}>Cancel safely</Button>}
          {canInstallUpdate && <Button variant="primary" disabled={versionBusy} onClick={() => setShowInstall(true)}>Install pack {update.latestVersionName ?? 'update'}</Button>}
          {providerUpdates && <Button icon={<RotateCw size={14} />} disabled={versionBusy} onClick={() => void command('versions.check', { serverId: server.id })}>{busy.has('versions.check') ? 'Checking…' : 'Check pack release'}</Button>}
        </div>
      </header>
      <div className={styles.modpackFacts}>
        <div><span>Installed release</span><strong>{release}</strong></div>
        <div><span>Minecraft</span><strong>{update.minecraftVersion || server.minecraftVersion}</strong></div>
        <div><span>Loader</span><strong>{[update.loader || server.ecosystem, update.loaderVersion || server.loaderVersion].filter(Boolean).join(' ')}</strong></div>
      </div>
      <div className={styles.modpackUpdate} data-tone={updatePresentation.tone}>
        <div>
          <StatusBadge tone={updatePresentation.tone}>{providerUpdates ? update.status : 'Local pack'}</StatusBadge>
          <span>
            <strong>{updatePresentation.detail}</strong>
            {providerUpdates && update.checkedAt && <small>Last checked {new Date(update.checkedAt).toLocaleString()}</small>}
            {providerUpdates && !identity.labelsAvailable && <small>Check the release to refresh missing names.</small>}
          </span>
        </div>
        {update.operationPercent != null && <div className={styles.updateProgress} aria-label={`Pack update progress ${update.operationPercent.toFixed(0)} percent`}><i><b style={{ width: `${Math.max(0, Math.min(100, update.operationPercent))}%` }} /></i><span>{update.operationStep || update.operationState} · {update.operationPercent.toFixed(0)}%</span>{update.operationDetail && update.operationDetail !== update.operationStep && <small>{update.operationDetail}</small>}</div>}
      </div>
      <UpdateInstallDialog open={showInstall} onClose={() => setShowInstall(false)} server={server} update={update} />
      {migrationReview && <MigrationReviewDialog key={migrationReview.reviewOperationId} open={dismissedReviewId !== migrationReview.reviewOperationId} onClose={() => setDismissedReviewId(migrationReview.reviewOperationId)} server={server} review={migrationReview} />}
    </section>
    <details className={styles.packSection} onToggle={event => setShowInventory(event.currentTarget.open)}>
      <summary>Installed mods · {snapshot.plugins.length}</summary>
      {showInventory && <InstalledPackMods items={snapshot.plugins} />}
    </details>
    <details className={styles.packSection}>
      <summary>{providerUpdates ? 'Release details' : 'Archive details'}</summary>
      <dl className={styles.packDetails}>
        {providerUpdates && update.releaseChannel && <div><dt>Channel</dt><dd>{update.releaseChannel}</dd></div>}
        {providerUpdates && <div><dt>Updates</dt><dd>Whole pack release</dd></div>}
        <div><dt>{providerUpdates ? 'Project ID' : 'Archive name'}</dt><dd><code>{pack.projectId}</code></dd></div>
        <div><dt>{providerUpdates ? 'Release ID' : 'Archive ID'}</dt><dd><code>{pack.versionId}</code></dd></div>
      </dl>
      {providerUpdates && <p>Mods update together with the pack. Review local changes before installing. Recovery snapshots are in Versions.</p>}
    </details>
  </div>;
}

const modsPerPage = 50;

function InstalledPackMods({ items }: { items: PluginInventoryEntry[] }) {
  const [query, setQuery] = useState('');
  const [pageIndex, setPageIndex] = useState(0);
  const needle = query.trim().toLowerCase();
  const results = useMemo(() => needle
    ? items.filter(item => [item.name, item.fileName, item.version].some(value => value?.toLowerCase().includes(needle)))
    : items, [items, needle]);
  if (!items.length) return <p>No installed mods reported.</p>;
  const lastPage = Math.max(0, Math.ceil(results.length / modsPerPage) - 1);
  const current = Math.min(pageIndex, lastPage);
  const start = current * modsPerPage;
  const end = Math.min(results.length, start + modsPerPage);
  return <>
    <p>Read only. Per-file pack ownership is not available.</p>
    <div className={styles.modSearch}>
      <SearchInput aria-label="Search installed mods" placeholder="Name, JAR file or version" value={query}
        onChange={event => { setQuery(event.target.value); setPageIndex(0); }} />
      <span role="status">{results.length ? `${start + 1}–${end} of ${results.length}` : 'No matches'}</span>
      {lastPage > 0 && <div>
        <Button disabled={current === 0} onClick={() => setPageIndex(current - 1)}>Previous</Button>
        <Button disabled={current === lastPage} onClick={() => setPageIndex(current + 1)}>Next</Button>
      </div>}
      {!results.length && <Button onClick={() => { setQuery(''); setPageIndex(0); }}>Clear search</Button>}
    </div>
    {results.length > 0 && <InstalledAddonInventory items={results.slice(start, end)} kind="mods" />}
  </>;
}

function InstalledAddonInventory({ items, kind, renderActions }: {
  items: PluginInventoryEntry[]; kind: 'plugins' | 'mods'; renderActions?: (plugin: PluginInventoryEntry) => ReactNode;
}) {
  return <table data-readonly={!renderActions || undefined} className={`${styles.table} ${pluginStyles.pluginResponsiveTable} ${pluginStyles.pluginInstalledTable}`}><thead><tr><th>{kind === 'mods' ? 'Mod' : 'Plugin'}</th><th>Version</th><th>JAR state</th><th>Load health</th><th>Compatibility</th>{renderActions && <th />}</tr></thead><tbody>{items.map(plugin => <tr key={plugin.relativePath}><td><strong>{plugin.name}</strong><details className={styles.addonDetails}><summary>File details</summary>
    <span>{plugin.fileName} · {bytes(plugin.sizeBytes)}</span>
    <span>{plugin.loadEvidence}</span><span>{plugin.compatibilityReason}</span>
  </details></td><td>{plugin.version}</td><td><StatusBadge tone={plugin.enabled ? 'success' : 'neutral'}>{plugin.enabled ? 'Active' : 'Disabled'}</StatusBadge></td><td><StatusBadge tone={plugin.loadState === 'Failed' ? 'danger' : plugin.loadState === 'Loaded' ? 'success' : plugin.loadState === 'Pending' ? 'info' : 'neutral'} title={plugin.loadEvidence}>{plugin.loadState}</StatusBadge></td><td><StatusBadge tone={plugin.compatibility === 'Incompatible' ? 'danger' : plugin.compatibility === 'Unknown' ? 'warning' : 'success'}>{plugin.compatibility === 'LikelyCompatible' ? 'Likely compatible' : plugin.compatibility}</StatusBadge></td>{renderActions && <td><div className={styles.tableActions}>{renderActions(plugin)}</div></td>}</tr>)}</tbody></table>;
}

type AddonSection = 'installed' | 'browse' | 'updates' | 'problems';
type PluginUpdateMatch = { pluginPath: string; currentVersionId: string; release: PluginRelease | null; error?: string };
type LocalPluginSelection = {
  cancelled: boolean;
  token?: string;
  fileName?: string;
  expiresAt?: string;
  plugin?: {
    name: string;
    version: string;
    id: string;
    loader: string;
    sizeBytes: number;
    dependencies: string[];
    compatibility: 'Compatible' | 'LikelyCompatible' | 'Incompatible' | 'Unknown';
    compatibilityReason: string;
    clientRequirement: 'ServerOnly' | 'ClientOptional' | 'ClientAndServer' | 'ClientOnly' | 'Unknown';
  };
};

function AddonsPage({ server, kind }: { server: ServerSummary; kind: 'plugins' | 'mods' }) {
  const snapshot = useAppStore(state => state.snapshot)!;
  const command = useAppStore(state => state.command);
  const bridge = useAppStore(state => state.bridge);
  const busy = useAppStore(state => state.busy);
  const [section, setSection] = useState<AddonSection>(() => {
    const requested = new URLSearchParams(window.location.search).get('mode')?.replace(`${kind}-`, '') as AddonSection | undefined;
    return requested && ['installed', 'browse', 'updates', 'problems'].includes(requested) ? requested : 'installed';
  });
  const [providers, setProviders] = useState<PluginProviderStatus[]>([]);
  const [provider, setProvider] = useState<'Modrinth' | 'CurseForge'>('Modrinth');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<PluginProject[]>([]);
  const [selected, setSelected] = useState<PluginProject | null>(null);
  const [release, setRelease] = useState<PluginRelease | null>(null);
  const [installPlan, setInstallPlan] = useState<PluginInstallPlan | null>(null);
  const [browseError, setBrowseError] = useState('');
  const [searching, setSearching] = useState(false);
  const [updates, setUpdates] = useState<PluginUpdateMatch[]>([]);
  const [updatesLoading, setUpdatesLoading] = useState(false);
  const [pending, setPending] = useState<{ kind: 'remove' | 'toggle'; path: string; name: string; enabled?: boolean } | null>(null);
  const [pendingInstall, setPendingInstall] = useState<PluginRelease | null>(null);
  const [pendingDependencyBatch, setPendingDependencyBatch] = useState(false);
  const [contentOperations, setContentOperations] = useState<ManagedContentOperation[]>([]);
  const [contentPollEpoch, setContentPollEpoch] = useState(0);
  const [localSelection, setLocalSelection] = useState<LocalPluginSelection | null>(null);
  const [configPlugin, setConfigPlugin] = useState<(typeof snapshot.plugins)[number] | null>(null);
  const isMod = kind === 'mods';
  const singular = isMod ? 'mod' : 'plugin';
  const title = isMod ? 'Mods' : 'Plugins';
  const methods = isMod ? {
    providers: 'mods.providers', search: 'mods.search', release: 'mods.release', plan: 'mods.plan', chooseLocal: 'mods.chooseLocal',
    installLocal: 'mods.installLocal', install: 'mods.install', installPlan: 'mods.installPlan', setEnabled: 'mods.setEnabled', remove: 'mods.remove',
    openFolder: 'mods.openFolder', configFiles: 'mods.configFiles'
  } as const : {
    providers: 'plugins.providers', search: 'plugins.search', release: 'plugins.release', plan: 'plugins.plan', chooseLocal: 'plugins.chooseLocal',
    installLocal: 'plugins.installLocal', install: 'plugins.install', installPlan: 'plugins.installPlan', setEnabled: 'plugins.setEnabled', remove: 'plugins.remove',
    openFolder: 'plugins.openFolder', configFiles: 'plugins.configFiles'
  } as const;
  const stopped = server.state === 'Stopped';
  const running = server.state === 'Running';
  const canApply = stopped || running;
  const hasActiveContentOperation = contentOperations.some(operation => !operation.isTerminal);
  const hasActiveContentOperationRef = useRef(hasActiveContentOperation);
  const browseGeneration = useRef(0);
  const browseAbort = useRef<AbortController | null>(null);
  const installPlanRef = useRef<PluginInstallPlan | null>(null);
  hasActiveContentOperationRef.current = hasActiveContentOperation;
  const operationBusy = [...busy].some(method => method.startsWith(`${kind}.`)) || hasActiveContentOperation;
  const updateIdentityKey = useMemo(() => snapshot.plugins
    .filter(plugin => (plugin.provider === 'Modrinth' || plugin.provider === 'CurseForge') && plugin.providerProjectId)
    .slice(0, 100)
    .map(plugin => `${plugin.relativePath}|${plugin.providerProjectId}|${plugin.providerVersionId ?? ''}`)
    .sort()
    .join('\n'), [snapshot.plugins]);
  const beginBrowseRequest = () => {
    browseAbort.current?.abort();
    const request = { generation: ++browseGeneration.current, controller: new AbortController() };
    browseAbort.current = request.controller;
    return request;
  };
  const cancelBrowseRequest = () => {
    browseGeneration.current += 1;
    browseAbort.current?.abort();
    browseAbort.current = null;
  };
  const setCurrentInstallPlan = useCallback((plan: PluginInstallPlan | null) => {
    installPlanRef.current = plan;
    setInstallPlan(plan);
  }, []);
  const revokeInstallPlan = useCallback((plan: PluginInstallPlan | null = installPlanRef.current) => {
    if (plan === installPlanRef.current) setCurrentInstallPlan(null);
    const authorizationId = plan?.authorization?.authorizationId;
    if (authorizationId && bridge)
      void bridge.request('content.invalidatePlan', { authorizationId }).catch(() => undefined);
  }, [bridge, setCurrentInstallPlan]);
  useEffect(() => {
    setCurrentInstallPlan(null);
    return () => {
      browseGeneration.current += 1;
      browseAbort.current?.abort();
      browseAbort.current = null;
      const plan = installPlanRef.current;
      installPlanRef.current = null;
      const authorizationId = plan?.authorization?.authorizationId;
      if (authorizationId && bridge)
        void bridge.request('content.invalidatePlan', { authorizationId }).catch(() => undefined);
    };
  }, [bridge, server.id, setCurrentInstallPlan]);
  useEffect(() => {
    if (section !== 'browse') revokeInstallPlan();
  }, [section, revokeInstallPlan]);
  useEffect(() => { void command<PluginProviderStatus[]>(methods.providers, { serverId: server.id }).then(setProviders).catch(() => undefined); }, [command, server.id, methods.providers]);
  useEffect(() => {
    let active = true;
    let timer = 0;
    if (!bridge) return () => { active = false; };
    const poll = () => void bridge.request<ManagedContentOperation[]>('content.operations', { serverId: server.id })
      .then(next => {
        if (!active) return;
        const operations = Array.isArray(next) ? next : [];
        setContentOperations(operations);
        if (operations.some(operation => !operation.isTerminal))
          timer = window.setTimeout(poll, 500);
      })
      .catch(() => { if (active && hasActiveContentOperationRef.current) timer = window.setTimeout(poll, 500); });
    poll();
    return () => { active = false; window.clearTimeout(timer); };
  }, [bridge, server.id, contentPollEpoch]);
  useEffect(() => {
    if (section !== 'updates') return;
    let active = true;
    const identified = snapshot.plugins
      .filter(plugin => (plugin.provider === 'Modrinth' || plugin.provider === 'CurseForge') && plugin.providerProjectId)
      .slice(0, 100);
    setUpdatesLoading(true);
    void (async () => {
      const next: PluginUpdateMatch[] = [];
      for (const plugin of identified) {
        try {
          const latest = await command<PluginRelease | null>(methods.release, {
            serverId: server.id,
            projectId: plugin.providerProjectId,
            provider: plugin.provider
          });
          next.push({ pluginPath: plugin.relativePath, currentVersionId: plugin.providerVersionId ?? '', release: latest });
        } catch (error) {
          next.push({ pluginPath: plugin.relativePath, currentVersionId: plugin.providerVersionId ?? '', release: null,
            error: error instanceof Error ? error.message : 'Update lookup failed.' });
        }
        if (!active) return;
      }
      if (active) setUpdates(next);
    })().finally(() => { if (active) setUpdatesLoading(false); });
    return () => { active = false; };
  }, [section, server.id, updateIdentityKey, command, methods.release]);
  const search = () => {
    revokeInstallPlan();
    setBrowseError(''); setSelected(null); setRelease(null);
    if (!bridge) { setBrowseError('The native catalog bridge is unavailable.'); return; }
    const request = beginBrowseRequest();
    setSearching(true);
    void bridge.request<PluginProject[]>(methods.search, { serverId: server.id, search: query, limit: 20, provider }, request.controller.signal)
      .then(next => {
        if (browseGeneration.current === request.generation && !request.controller.signal.aborted) setResults(next);
      }).catch(error => {
        if (browseGeneration.current === request.generation && !request.controller.signal.aborted)
          setBrowseError(error instanceof Error ? error.message : `${title} search is unavailable.`);
      }).finally(() => {
        if (browseGeneration.current === request.generation && !request.controller.signal.aborted) setSearching(false);
      });
  };
  const choose = (project: PluginProject) => {
    revokeInstallPlan();
    setSelected(project); setRelease(null); setBrowseError('');
    if (!bridge) { setBrowseError('The native catalog bridge is unavailable.'); return; }
    const request = beginBrowseRequest();
    setSearching(false);
    void bridge.request<PluginRelease | null>(methods.release, { serverId: server.id, projectId: project.projectId, provider: project.provider }, request.controller.signal)
      .then(resolved => {
        if (browseGeneration.current !== request.generation || request.controller.signal.aborted) return;
        setRelease(resolved);
        if (resolved)
          void bridge.request<PluginInstallPlan>(methods.plan, {
            serverId: server.id, projectId: resolved.projectId, versionId: resolved.versionId, provider: resolved.provider
          }, request.controller.signal).then(plan => {
            if (browseGeneration.current === request.generation && !request.controller.signal.aborted) setCurrentInstallPlan(plan);
            else revokeInstallPlan(plan);
          }).catch(error => {
            if (browseGeneration.current === request.generation && !request.controller.signal.aborted)
              setBrowseError(error instanceof Error ? error.message : 'The dependency plan could not be resolved.');
          });
      }).catch(error => {
        if (browseGeneration.current === request.generation && !request.controller.signal.aborted)
          setBrowseError(error instanceof Error ? error.message : 'No compatible release could be resolved.');
      });
  };
  const chooseLocal = () => {
    void command<LocalPluginSelection>(methods.chooseLocal, { serverId: server.id }).then(selection => {
      if (!selection.cancelled && selection.token && selection.plugin)
        setLocalSelection(selection);
    });
  };
  const installLocal = () => {
    if (!localSelection?.token) return;
    const token = localSelection.token;
    setLocalSelection(null);
    void command(methods.installLocal, { serverId: server.id, token, restartIfRunning: running });
  };
  const installRemote = () => {
    if (!pendingInstall) return;
    const selectedRelease = pendingInstall;
    setPendingInstall(null);
    const operationId = crypto.randomUUID();
    void command<ManagedContentOperation>(methods.install, {
      serverId: server.id,
      projectId: selectedRelease.projectId,
      versionId: selectedRelease.versionId,
      provider: selectedRelease.provider,
      restartIfRunning: running,
      operationId
    }).then(operation => {
      setContentOperations(current => [operation, ...current.filter(item => item.operationId !== operation.operationId)]);
      setContentPollEpoch(value => value + 1);
    });
  };
  const dependencyIsInstalled = (dependency: PluginRelease['dependencies'][number]) => snapshot.plugins.some(plugin =>
    (dependency.projectId.length > 0 && (plugin.id.localeCompare(dependency.projectId, undefined, { sensitivity: 'accent' }) === 0 ||
      plugin.providerProjectId?.localeCompare(dependency.projectId, undefined, { sensitivity: 'accent' }) === 0)) ||
    (dependency.fileName.length > 0 && plugin.fileName.localeCompare(dependency.fileName, undefined, { sensitivity: 'accent' }) === 0));
  const requiredDependencies = release?.dependencies.filter(item => item.type === 'required') ?? [];
  const unresolvedRequiredDependencies = requiredDependencies.filter(dependency => !dependencyIsInstalled(dependency));
  const installDependency = (dependency: PluginRelease['dependencies'][number]) => {
    if (!dependency.projectId || !dependency.versionId) {
      setBrowseError(`The provider did not supply an exact installable release for ${dependency.fileName || dependency.projectId || 'this dependency'}.`);
      return;
    }
    void command<ManagedContentOperation>(methods.install, { serverId: server.id, projectId: dependency.projectId, versionId: dependency.versionId, provider: release?.provider ?? provider, restartIfRunning: running, operationId: crypto.randomUUID() })
      .then(operation => {
        setContentOperations(current => [operation, ...current.filter(item => item.operationId !== operation.operationId)]);
        setContentPollEpoch(value => value + 1);
      });
  };
  const installAllDependencies = async () => {
    setPendingDependencyBatch(false);
    if (!release || !installPlan) return;
    const reviewedPlan = installPlan;
    setCurrentInstallPlan(null);
    try {
      const operation = await command<ManagedContentOperation>(methods.installPlan, {
        serverId: server.id, projectId: release.projectId, versionId: release.versionId,
        provider: release.provider, restartIfRunning: running, operationId: crypto.randomUUID(),
        planAuthorization: reviewedPlan.authorization ?? null
      });
      setContentOperations(current => [operation, ...current.filter(item => item.operationId !== operation.operationId)]);
      setContentPollEpoch(value => value + 1);
    } catch {
      revokeInstallPlan(reviewedPlan);
    }
  };
  const cancelContentOperation = (operationId: string) => void command('content.cancel', { operationId })
    .then(() => setContentPollEpoch(value => value + 1));
  const operationFor = (projectId: string, versionId?: string) => contentOperations.find(operation =>
    operation.projectId === projectId && (!versionId || operation.versionId === versionId));
  const installedFor = (projectId: string, versionId?: string) => snapshot.plugins.find(plugin =>
    plugin.provider === (release?.provider ?? provider) && plugin.providerProjectId === projectId &&
    (!versionId || plugin.providerVersionId === versionId));
  const projectState = (projectId: string, versionId?: string): { label: string; tone: 'neutral' | 'info' | 'success' | 'warning' | 'danger' } | null => {
    const operation = operationFor(projectId, versionId);
    if (operation && (!operation.isTerminal || operation.progress.stage === 'Failed' || operation.progress.stage === 'Cancelled'))
      return { label: operation.progress.stage === 'PendingRestart' ? 'Installed · restart required' : operation.progress.stage.replace(/([a-z])([A-Z])/g, '$1 $2'), tone: operation.progress.stage === 'Failed' ? 'danger' : operation.progress.stage === 'Cancelled' ? 'warning' : 'info' };
    const installed = installedFor(projectId, versionId);
    if (installed)
      return { label: installed.loadState === 'Loaded' ? 'Loaded' : installed.loadState === 'Failed' ? 'Failed' : installed.enabled ? 'Installed' : 'Disabled', tone: installed.loadState === 'Loaded' ? 'success' : installed.loadState === 'Failed' ? 'danger' : installed.enabled ? 'success' : 'neutral' };
    if (operation?.isTerminal && operation.success)
      return { label: operation.progress.stage === 'Loaded' ? 'Loaded' : 'Installed', tone: 'success' };
    return null;
  };
  const problems = snapshot.plugins.flatMap(plugin => {
    const issues: string[] = [];
    if (plugin.duplicateId) issues.push('Another installed JAR declares the same plugin ID.');
    if (plugin.compatibility === 'Incompatible') issues.push(plugin.compatibilityReason);
    if (plugin.compatibility === 'Unknown') issues.push(plugin.compatibilityReason);
    if (plugin.loadState === 'Failed') issues.push(plugin.loadEvidence);
    const declared = plugin.dependencyDetails.length ? plugin.dependencyDetails : plugin.dependencies.map(id => ({ id, kind: 'Required' as const }));
    for (const dependency of declared.filter(item => item.kind === 'Required'))
      if (!snapshot.plugins.some(candidate => candidate.id.localeCompare(dependency.id, undefined, { sensitivity: 'accent' }) === 0))
        issues.push(`Required dependency ${dependency.id} is not present in the current inventory.`);
    return issues.map(issue => ({ plugin: plugin.name, issue }));
  });
  const optionalDependencies = snapshot.plugins.flatMap(plugin => {
    const declared = plugin.dependencyDetails.length ? plugin.dependencyDetails : [];
    return declared.filter(item => item.kind === 'Optional' && !snapshot.plugins.some(candidate => candidate.id.localeCompare(item.id, undefined, { sensitivity: 'accent' }) === 0))
      .map(item => ({ plugin: plugin.name, dependency: item.id }));
  });
  const confirm = () => {
    if (!pending) return;
    const request = pending.kind === 'remove'
      ? command(methods.remove, { serverId: server.id, relativePath: pending.path, restartIfRunning: running })
      : command(methods.setEnabled, { serverId: server.id, relativePath: pending.path, enabled: pending.enabled, restartIfRunning: running });
    void request.finally(() => setPending(null));
  };
  const selectedOperation = release ? operationFor(release.projectId, release.versionId) : null;
  const selectedInstalled = release ? installedFor(release.projectId, release.versionId) : null;
  const selectedState = release ? projectState(release.projectId, release.versionId) : null;
  return <div className={pluginStyles.pluginLayout}>
    <section className={styles.panel}>
      <div className={pluginStyles.pluginHeader}><div><h2>{title}</h2></div><div className={page.actions}><Button variant="subtle" icon={<FolderOpen size={14} />} onClick={() => void command(methods.openFolder, { serverId: server.id })}>{isMod ? 'Mod folder' : 'Plugin folder'}</Button><Button disabled={!canApply || operationBusy} onClick={chooseLocal}>Install local JAR</Button></div></div>
      <nav className={pluginStyles.pluginTabs} aria-label={`${title} sections`}>{(['installed', 'browse', 'updates', 'problems'] as const).map(value => <button key={value} data-selected={section === value} aria-pressed={section === value} onClick={() => setSection(value)}>{value[0].toUpperCase() + value.slice(1)}{value === 'installed' ? ` ${snapshot.plugins.length}` : value === 'problems' && problems.length ? ` ${problems.length}` : ''}</button>)}</nav>
      {running && <div className={styles.contextNote}>Applying a {singular} change will save and stop the server, make the reversible change, then validate a full restart. If startup fails, ChunkPilot restores the previous JAR.</div>}
      {!canApply && <div className={styles.contextNote}>Wait for the current server operation to finish before changing {kind}. Browsing remains available.</div>}
      {section === 'installed' && (snapshot.plugins.length ? <InstalledAddonInventory items={snapshot.plugins} kind={kind} renderActions={plugin => <><Button variant="subtle" onClick={() => setConfigPlugin(plugin)}>Configure</Button><Button variant="subtle" disabled={!canApply || operationBusy} onClick={() => setPending({ kind: 'toggle', path: plugin.relativePath, name: plugin.name, enabled: !plugin.enabled })}>{plugin.enabled ? 'Disable' : 'Enable'}</Button><Button variant="subtle" disabled={!canApply || operationBusy} onClick={() => setPending({ kind: 'remove', path: plugin.relativePath, name: plugin.name })}>Remove</Button></>} /> : <EmptyState title={`No ${singular} JARs found`} detail={`Install a local JAR or browse compatible releases from an official provider. ChunkPilot inspects metadata without executing ${singular} code.`} />)}
      {section === 'browse' && <div className={pluginStyles.pluginBrowser}>
        {isMod && <div className={pluginStyles.providerStrip} role="tablist" aria-label="Mod provider">{(['Modrinth', 'CurseForge'] as const).map(option => { const status = providers.find(item => item.provider === option); return <button key={option} type="button" role="tab" aria-selected={provider === option} data-selected={provider === option} disabled={status?.available === false} title={status?.detail} onClick={() => { cancelBrowseRequest(); revokeInstallPlan(); setSearching(false); setProvider(option); setResults([]); setSelected(null); setRelease(null); setBrowseError(''); }}>{option}</button>; })}</div>}
        <div className={pluginStyles.pluginSearch}><SearchInput value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') search(); }} placeholder={`Search official ${provider} ${kind}`} aria-label={`Search official ${provider} ${kind}`} /><Button variant="primary" disabled={searching || providers.find(item => item.provider === provider)?.available === false} onClick={search}>{searching ? 'Searching…' : 'Search'}</Button></div>
        <div className={pluginStyles.providerStrip}>{providers.map(provider => <span key={provider.provider}><StatusBadge tone={provider.available ? 'success' : 'neutral'}>{provider.provider}</StatusBadge>{provider.detail}</span>)}</div>
        {browseError && <div className={styles.contextNote}>{browseError}</div>}
        <div className={pluginStyles.pluginResults}>{results.length ? results.map(project => { const state = projectState(project.projectId); return <button key={`${project.provider}-${project.projectId}`} data-selected={selected?.projectId === project.projectId && selected.provider === project.provider} aria-pressed={selected?.projectId === project.projectId && selected.provider === project.provider} onClick={() => choose(project)}><span className={pluginStyles.pluginMonogram} aria-hidden="true">{project.name.slice(0, 2).toUpperCase()}</span><span><span className={pluginStyles.pluginProjectTitle}><strong>{project.name}</strong>{state && <StatusBadge tone={state.tone}>{state.label}</StatusBadge>}</span><small>{project.provider} · {project.author} · {project.downloads == null ? 'Downloads unavailable' : `${project.downloads.toLocaleString()} downloads`}{isMod ? ` · ${clientRequirementLabel(project.clientRequirement)}` : ''}</small><p>{project.summary}</p></span></button>; }) : <EmptyState title={`Search the official ${provider} catalog`} detail={`Results are filtered to exact Minecraft ${server.minecraftVersion} and ${server.ecosystem}. Unknown dedicated-server compatibility remains clearly marked for staged review.`} />}</div>
        {selected && <aside className={pluginStyles.pluginRelease}><header><div><strong>{selected.name}</strong><p>{selected.summary}</p></div>{release && <StatusBadge tone={release.integrity !== 'unavailable' ? 'success' : 'danger'}>{release.integrity === 'sha512' ? 'SHA-512' : release.integrity === 'sha1' ? 'SHA-1' : 'No verified hash'}</StatusBadge>}</header>{release ? <><dl><div><dt>Provider</dt><dd>{release.provider}</dd></div><div><dt>Release</dt><dd>{release.versionName} · {release.releaseChannel}</dd></div><div><dt>Compatibility</dt><dd>Minecraft {release.minecraftVersion} · {release.loader}</dd></div>{isMod && <div><dt>Friends</dt><dd>{clientRequirementLabel(release.clientRequirement)}</dd></div>}<div><dt>File</dt><dd>{release.fileName} · {bytes(release.sizeBytes)}</dd></div><div><dt>Dependencies</dt><dd>{release.dependencies.length ? `${requiredDependencies.length} required · ${release.dependencies.length} total` : 'None declared'}</dd></div></dl>
          {unresolvedRequiredDependencies.length > 0 && <div className={styles.contextNote}><strong>Required dependencies</strong><p>ChunkPilot resolves the exact compatible dependency graph before changing files. The Agent applies it as one reversible plan.</p><div className={page.actions}>{unresolvedRequiredDependencies.map(item => <Button key={`${item.projectId}-${item.versionId}`} variant="subtle" disabled={!item.projectId || !item.versionId || operationBusy} onClick={() => installDependency(item)}>Install {item.fileName || item.projectId || 'dependency'}</Button>)}<Button disabled={operationBusy || !installPlan?.canInstall} title={installPlan?.problems?.join(' ') || undefined} onClick={() => setPendingDependencyBatch(true)}>Install complete verified plan</Button></div></div>}
          {selectedOperation && <div className={pluginStyles.operationState} role="status"><div><StatusBadge tone={selectedState?.tone ?? 'info'}>{selectedState?.label ?? selectedOperation.progress.stage}</StatusBadge>{selectedOperation.progress.percent != null && <span>{Math.round(selectedOperation.progress.percent)}%</span>}</div><p>{selectedOperation.error ?? selectedOperation.progress.message}</p>{selectedOperation.progress.totalBytes != null && <small>{bytes(selectedOperation.progress.bytesTransferred ?? 0)} / {bytes(selectedOperation.progress.totalBytes)}</small>}{!selectedOperation.isTerminal && selectedOperation.isCancellable && <Button variant="subtle" onClick={() => cancelContentOperation(selectedOperation.operationId)}>Cancel</Button>}</div>}
          <Button variant="primary" disabled={!canApply || release.integrity === 'unavailable' || operationBusy || unresolvedRequiredDependencies.length > 0 || release.clientRequirement === 'ClientOnly' || Boolean(selectedInstalled) || selectedOperation?.success === true} onClick={() => setPendingInstall(release)}>{selectedInstalled ? selectedInstalled.loadState === 'Loaded' ? 'Loaded' : 'Installed' : selectedOperation?.success === true ? selectedOperation.progress.stage === 'Loaded' ? 'Loaded' : 'Installed' : selectedOperation?.progress.stage === 'Failed' || selectedOperation?.progress.stage === 'Cancelled' ? 'Retry verified release' : running ? 'Install and restart' : 'Install verified release'}</Button></> : <p className={page.muted}>Resolving an exact release for Minecraft {server.minecraftVersion} and {server.ecosystem}…</p>}</aside>}
      </div>}
      {section === 'updates' && (updatesLoading ? <div className={pluginStyles.pluginNotice}><History size={24} /><div><h3>Checking exact provider releases…</h3><p>Only provider-installed {kind} with persisted identity are checked. Local JARs are never guessed.</p></div></div> : updates.length ? <table className={`${styles.table} ${pluginStyles.pluginResponsiveTable} ${pluginStyles.pluginUpdatesTable}`}><thead><tr><th>{isMod ? 'Mod' : 'Plugin'}</th><th>Installed</th><th>Compatible release</th><th>Status</th><th /></tr></thead><tbody>{updates.map(match => { const plugin = snapshot.plugins.find(item => item.relativePath === match.pluginPath); const available = Boolean(match.release && match.release.versionId !== match.currentVersionId); const dependencyBlocked = match.release?.dependencies.some(item => item.type === 'required' && !dependencyIsInstalled(item)) ?? false; return plugin ? <tr key={match.pluginPath}><td><strong>{plugin.name}</strong><small className={styles.cellMeta}>{plugin.installSource} · Minecraft {server.minecraftVersion}</small></td><td>{plugin.version}</td><td>{match.release?.versionName ?? 'Unavailable'}</td><td><StatusBadge tone={match.error || dependencyBlocked ? 'warning' : available ? 'info' : 'success'}>{match.error ? 'Check failed' : dependencyBlocked ? 'Needs dependency' : available ? 'Update available' : 'Current'}</StatusBadge></td><td><Button variant="subtle" disabled={!canApply || !available || operationBusy || dependencyBlocked} title={dependencyBlocked ? 'Install the required dependencies first.' : match.error} onClick={() => match.release && setPendingInstall(match.release)}>{available ? running ? 'Update and restart' : 'Update' : 'Up to date'}</Button></td></tr> : null; })}</tbody></table> : <div className={pluginStyles.pluginNotice}><History size={24} /><div><h3>No provider identity to match</h3><p>Install a {singular} from Browse to retain its exact provider project and release. Local and sideloaded JARs remain unmanaged because ChunkPilot will not guess their source.</p></div></div>)}
      {section === 'problems' && <>{problems.length ? <div className={pluginStyles.problemList}>{problems.map((problem, index) => <div key={`${problem.plugin}-${index}`}><CircleHelp size={17} /><span><strong>{problem.plugin}</strong><p>{problem.issue}</p></span></div>)}</div> : <EmptyState title="No inventory problems detected" detail={`This confirms only bounded metadata, duplicate checks, and required dependencies. It is not proof that every ${singular} will run correctly.`} />}{optionalDependencies.length > 0 && <details className={styles.inventory}><summary>Optional integrations not installed ({optionalDependencies.length})</summary><div className={pluginStyles.problemList}>{optionalDependencies.map(item => <div key={`${item.plugin}-${item.dependency}`}><CircleHelp size={17} /><span><strong>{item.plugin}</strong><p>Optional integration {item.dependency} is not installed. This does not block the {singular}.</p></span></div>)}</div></details>}</>}
    </section>
    <ConfirmDialog open={localSelection !== null} title={`Install ${localSelection?.plugin?.name ?? localSelection?.fileName ?? `local ${singular}`}?`} detail={localSelection?.plugin ? `${localSelection.plugin.version} · ${localSelection.plugin.loader || 'Loader metadata unavailable'} · ${bytes(localSelection.plugin.sizeBytes)}. ${isMod ? `${clientRequirementLabel(localSelection.plugin.clientRequirement)}. ` : ''}${localSelection.plugin.dependencies.length ? `Declares dependencies: ${localSelection.plugin.dependencies.join(', ')}. ` : ''}${localSelection.plugin.compatibilityReason}${running ? ' The running server will save, stop, and restart.' : ''}` : `ChunkPilot could not inspect ${singular} metadata.`} confirmLabel={running ? 'Install and restart' : `Install ${singular}`} onCancel={() => setLocalSelection(null)} onConfirm={installLocal} />
    <ConfirmDialog open={pendingInstall !== null} title={`Apply ${pendingInstall?.versionName ?? `${singular} release`}?`} detail={pendingInstall ? `${pendingInstall.provider} · ${pendingInstall.fileName} · ${bytes(pendingInstall.sizeBytes)} · Minecraft ${pendingInstall.minecraftVersion} · ${pendingInstall.loader}. The official provider hash is verified before activation.${isMod ? ` ${clientRequirementLabel(pendingInstall.clientRequirement)}.` : ''}${running ? ' The running server will save, stop, apply the reversible change, and restart.' : ''}` : ''} confirmLabel={running ? 'Apply and restart' : `Apply ${singular} change`} onCancel={() => setPendingInstall(null)} onConfirm={installRemote} />
    <ConfirmDialog open={pendingDependencyBatch} title={`Install ${singular} and required dependencies?`} detail={`${installPlan?.releases?.length ?? 0} exact provider file${installPlan?.releases?.length === 1 ? '' : 's'} will be hash-verified and applied as one reversible Agent operation: ${installPlan?.releases?.map(item => item.fileName).join(', ') || 'plan unavailable'}.${running ? ' The server will save, stop, and restart once after the full plan is applied.' : ''}`} confirmLabel={running ? 'Install plan and restart' : 'Install verified plan'} onCancel={() => setPendingDependencyBatch(false)} onConfirm={() => void installAllDependencies()} />
    <ConfirmDialog open={pending !== null} title={pending?.kind === 'remove' ? `Remove ${pending.name}?` : `${pending?.enabled ? 'Enable' : 'Disable'} ${pending?.name}?`} detail={pending?.kind === 'remove' ? `The JAR moves to ChunkPilot Recovery. Its configuration stays in the server folder.${running ? ' The server will save, stop, and restart; a failed start restores the JAR.' : ''}` : `The JAR moves between active and disabled storage.${running ? ' The server will save, stop, and restart; a failed start restores the previous state.' : ''}`} confirmLabel={pending?.kind === 'remove' ? running ? 'Remove and restart' : 'Move to Recovery' : running ? `${pending?.enabled ? 'Enable' : 'Disable'} and restart` : pending?.enabled ? `Enable ${singular}` : `Disable ${singular}`} destructive={pending?.kind === 'remove'} onCancel={() => setPending(null)} onConfirm={confirm} />
    <PluginConfigEditor open={configPlugin !== null} onClose={() => setConfigPlugin(null)} serverId={server.id} serverRunning={running} plugin={configPlugin} kind={kind} />
  </div>;
}

function BackupsPage({ server }: { server: ServerSummary }) {
  const snapshot = useAppStore(state => state.snapshot)!; const command = useAppStore(state => state.command); const busy = useAppStore(state => state.busy);
  const backupBusy = ['backups.create', 'backups.restore', 'backups.verify'].some(method => busy.has(method));
  const createLabel = busy.has('backups.create') ? 'Creating backup…' : 'Create backup';
  const createBackup = () => {
    if (backupBusy) return;
    void command('backups.create', { serverId: server.id }).catch(() => undefined);
  };
  return <section className={styles.panel}><div className={styles.pathBar}><div><strong>Recovery points</strong> <span className={page.muted}>· {snapshot.backups.length} complete</span></div><Button disabled={backupBusy} variant="primary" icon={<Archive size={14} />} onClick={createBackup}>{createLabel}</Button></div><div className={styles.contextNote}>{server.state === 'Stopped' ? 'The server is stopped. Verified recovery points can be restored.' : 'Stop the server before restoring. You can still create and verify backups.'}</div>{snapshot.backups.length ? <table className={`${styles.table} ${styles.records}`}><thead><tr><th>Created</th><th>Description</th><th>Size</th><th>Verification</th><th /></tr></thead><tbody>{snapshot.backups.map(backup => <tr key={backup.id}><td>{new Date(backup.createdAt).toLocaleString()}</td><td data-label="Description">{backup.description || backup.source}</td><td data-label="Size">{bytes(backup.sizeBytes)}</td><td data-label="Verification"><StatusBadge tone={backup.verified ? 'success' : 'warning'}>{backup.verified ? 'Verified' : 'Not verified'}</StatusBadge></td><td><div className={styles.tableActions}><Button disabled={backupBusy} variant="subtle" onClick={() => void command('backups.verify', { serverId: server.id, backupId: backup.id })}>Verify</Button><Button disabled={backupBusy || server.state !== 'Stopped' || !backup.verified} variant="subtle" title={!backup.verified ? 'Verify this backup before restoring it.' : server.state !== 'Stopped' ? 'Stop the server before restoring.' : undefined} onClick={() => void command('backups.restore', { serverId: server.id, backupId: backup.id })}>Restore</Button></div></td></tr>)}</tbody></table> : <EmptyState title="No complete backup found" detail="No verified backup is available for this world." />}</section>;
}

function VersionsPage({ server }: { server: ServerSummary }) {
  const snapshot = useAppStore(state => state.snapshot)!;
  const command = useAppStore(state => state.command);
  const [showInstall, setShowInstall] = useState(false);
  const [validationTarget, setValidationTarget] = useState<NonNullable<UpdateSummary['pendingValidation']> | null>(null);
  const [rollbackTarget, setRollbackTarget] = useState<{ serverId: string; version: VersionEntry } | null>(null);
  const [dismissedReviewId, setDismissedReviewId] = useState<string | null>(null);
  const markHealthyRequest = useRef<AbortController | null>(null);
  const busy = useAppStore(state => state.busy);
  const update = snapshot.update;
  const pendingValidation = update?.pendingValidation?.serverId === server.id
    ? update.pendingValidation
    : null;
  const isPaper = server.capabilities.versioning === 'paper';
  const loaderPlatform = server.capabilities.versioning === 'fabric' ? 'Fabric' :
    server.capabilities.versioning === 'quilt' ? 'Quilt' :
      server.capabilities.versioning === 'forge' ? 'Forge' :
        server.capabilities.versioning === 'neoforge' ? 'NeoForge' : null;
  useEffect(() => {
    setValidationTarget(null);
    return () => {
      markHealthyRequest.current?.abort();
      markHealthyRequest.current = null;
    };
  }, [server.id]);
  const isLoader = loaderPlatform !== null;
  const [catalog, setCatalog] = useState<MinecraftVersionCatalog | null>(null);
  const [paperBuilds, setPaperBuilds] = useState<PaperBuildEvidenceCatalog | null>(null);
  const [loaderBuilds, setLoaderBuilds] = useState<LoaderBuildEvidenceCatalog | null>(null);
  const [catalogError, setCatalogError] = useState('');
  useEffect(() => setRollbackTarget(null), [server.id]);
  useEffect(() => {
    let active = true;
    const applyCatalog = (result: MinecraftVersionCatalog) => { if (active) setCatalog(result); };
    const platform = isPaper ? 'Paper' : loaderPlatform ?? 'Vanilla';
    void command<MinecraftVersionCatalog>('creation.catalog', { platform, includeSnapshots: true }).then(result => {
      applyCatalog(result);
      if (result.stale && active) {
        void command<MinecraftVersionCatalog>('creation.catalog', { platform, includeSnapshots: true, forceRefresh: true })
          .then(applyCatalog)
          .catch(() => { /* the last-known-good inventory remains visible */ });
      }
    }).catch(error => { if (active) setCatalogError(error instanceof Error ? error.message : 'Version inventory unavailable.'); });
    return () => { active = false; };
  }, [command, isPaper, loaderPlatform]);
  useEffect(() => {
    if (!isPaper) { setPaperBuilds(null); return; }
    let active = true;
    void command<PaperBuildEvidenceCatalog>('creation.paperBuilds', { versionId: server.minecraftVersion })
      .then(result => { if (active) setPaperBuilds(result); })
      .catch(error => { if (active) setCatalogError(error instanceof Error ? error.message : 'Paper build inventory unavailable.'); });
    return () => { active = false; };
  }, [command, isPaper, server.minecraftVersion]);
  useEffect(() => {
    if (!loaderPlatform) { setLoaderBuilds(null); return; }
    let active = true;
    void command<LoaderBuildEvidenceCatalog>('creation.loaderBuilds', {
      platform: loaderPlatform,
      versionId: server.minecraftVersion
    }).then(result => { if (active) setLoaderBuilds(result); })
      .catch(error => { if (active) setCatalogError(error instanceof Error ? error.message : `${loaderPlatform} inventory unavailable.`); });
    return () => { active = false; };
  }, [command, loaderPlatform, server.minecraftVersion]);
  const versionBusy = ['versions.check', 'versions.install', 'versions.markHealthy', 'versions.rollback', 'versions.verify', 'versions.cancel'].some(method => busy.has(method));
  const installedEvidence = catalog?.versions.find(version => version.id === server.minecraftVersion) ?? null;
  const latestStable = catalog?.versions.find(version => version.id === catalog.manifestLatestReleaseId) ?? null;
  const buildNumber = Number(server.loaderVersion);
  const installedPaperBuild = isPaper && Number.isInteger(buildNumber)
    ? paperBuilds?.builds.find(build => build.id === buildNumber) ?? null
    : null;
  const installedLoaderBuild = isLoader
    ? loaderBuilds?.builds.find(build => build.loaderVersion === server.loaderVersion) ?? null
    : null;
  return <div className={styles.versionStack}>
    <section className={styles.panel}>
      <div className={styles.pathBar}>
        <div><strong>Versions and updates</strong> <span className={page.muted}>· installed Minecraft {server.minecraftVersion}{isPaper && server.loaderVersion ? ` · Paper build ${server.loaderVersion}` : isLoader && server.loaderVersion ? ` · ${loaderPlatform} ${server.loaderVersion}` : ''}</span></div>
        <div className={page.actions}>
          {update?.cancellable && <Button variant="subtle" disabled={busy.has('versions.cancel')} onClick={() => void command('versions.cancel', { serverId: server.id })}>Cancel safely</Button>}
          {update?.canInstall && <Button variant="primary" disabled={versionBusy} onClick={() => setShowInstall(true)}>Install {update.latestVersionName ?? 'update'}</Button>}
          <Button icon={<RotateCw size={14} />} disabled={versionBusy} onClick={() => void command('versions.check', { serverId: server.id })}>{busy.has('versions.check') ? 'Checking…' : 'Check for updates'}</Button>
        </div>
      </div>
      {update && <div className={styles.updateSummary}>
        <div><StatusBadge tone={update.canInstall ? 'warning' : update.sourceLinked ? 'success' : 'neutral'}>{update.status}</StatusBadge><strong>{update.detail}</strong><span>{update.checkedAt ? `Last checked ${new Date(update.checkedAt).toLocaleString()}` : update.sourceLinked ? 'Not checked yet' : 'No authoritative update source is linked.'}</span></div>
        {update.operationPercent != null && <div className={styles.updateProgress} aria-label={`Update progress ${update.operationPercent.toFixed(0)} percent`}><i><b style={{ width: `${Math.max(0, Math.min(100, update.operationPercent))}%` }} /></i><span>{update.operationStep || update.operationState} · {update.operationPercent.toFixed(0)}%</span>{update.operationDetail && update.operationDetail !== update.operationStep && <small>{update.operationDetail}</small>}</div>}
      </div>}
      {pendingValidation && <div className={styles.catalogPolicy}>
        <div><span>Validation needed</span><strong>{pendingValidation.versionName}</strong></div>
        <p>Confirm this update only after the server starts, answers a local status check, and you have joined or otherwise verified the gameplay you care about. The previous rollback snapshot will remain retained for 30 days.</p>
        <Button icon={<Check size={14} />} variant="primary" disabled={versionBusy} onClick={() => setValidationTarget(pendingValidation)}>{busy.has('versions.markHealthy') ? 'Saving validation…' : 'Mark update healthy'}</Button>
      </div>}
      {update && <UpdateInstallDialog open={showInstall} onClose={() => setShowInstall(false)} server={server} update={update} />}
      {update?.migrationReview && <MigrationReviewDialog key={update.migrationReview.reviewOperationId} open={dismissedReviewId !== update.migrationReview.reviewOperationId} onClose={() => setDismissedReviewId(update.migrationReview!.reviewOperationId)} server={server} review={update.migrationReview} />}
      {snapshot.versions.length ? <table className={`${styles.table} ${styles.records}`}><thead><tr><th>Version</th><th>Platform</th><th>Installed</th><th>Snapshot</th><th>Status</th><th /></tr></thead><tbody>{snapshot.versions.map(version => <tr key={version.id}><td><strong>{version.version}</strong><small className={styles.cellMeta}>{versionHealthLabel(version.health)}</small></td><td data-label="Platform">{version.platform}</td><td data-label="Installed">{version.installedAt ? new Date(version.installedAt).toLocaleDateString() : 'Unavailable'}</td><td data-label="Snapshot">{version.snapshotSizeBytes > 0 ? bytes(version.snapshotSizeBytes) : version.active ? 'Active files' : 'Unavailable'}{version.includesWorldData && <small className={styles.cellMeta}>World data included</small>}</td><td data-label="Status"><StatusBadge tone={version.active ? 'success' : version.rollbackReady ? 'info' : version.verified ? 'neutral' : 'warning'}>{version.active ? 'Active' : version.rollbackReady ? 'Rollback ready' : version.verified ? 'Verified' : 'Unverified'}</StatusBadge></td><td><div className={styles.tableActions}><Button disabled={versionBusy} variant="subtle" onClick={() => void command('versions.verify', { serverId: server.id, versionId: version.id })}>Verify</Button>{version.rollbackReady && <Button disabled={versionBusy} variant="subtle" onClick={() => setRollbackTarget({ serverId: server.id, version })}>Roll back</Button>}</div></td></tr>)}</tbody></table> : <EmptyState title="No rollback snapshots recorded" detail="Verified rollback snapshots appear after an update." />}
    </section>
    <details className={styles.versionEvidence}>
      <summary>Advanced version details</summary>
      {catalog && (isPaper
        ? <div className={styles.catalogPolicy}>
            <div><span>Installed Paper build</span><strong>{server.loaderVersion || 'Unavailable'}</strong></div>
            <div><span>Exact build evidence</span><strong>{installedPaperBuild?.support ?? 'Unavailable'}</strong></div>
            <p>{installedPaperBuild?.supportReason ?? paperBuilds?.message ?? 'PaperMC does not currently establish this exact installed build.'} Build updates and Minecraft-version upgrades remain separate operations.</p>
          </div>
        : isLoader
          ? <div className={styles.catalogPolicy}>
              <div><span>Installed loader</span><strong>{server.loaderVersion ? `${loaderPlatform} ${server.loaderVersion}` : 'Unavailable'}</strong></div>
              <div><span>Exact combination evidence</span><strong>{installedLoaderBuild?.support ?? 'Unavailable'}</strong></div>
              <p>{installedLoaderBuild?.supportReason ?? loaderBuilds?.message ?? `The official ${loaderPlatform} inventory does not currently establish this exact loader combination.`} Loader updates and Minecraft-version upgrades remain separate recovery-backed operations.</p>
            </div>
          : <div className={styles.catalogPolicy}>
            <div><span>Latest official stable</span><strong>{catalog.manifestLatestReleaseId || 'Unavailable'}</strong></div>
            <div><span>Latest runtime-verified stable</span><strong>{catalog.latestVerifiedReleaseId || 'None in this build'}</strong></div>
            <p>{latestStable?.supportReason ?? 'The inventory does not establish an applicable stable target.'} The catalog never installs an update automatically.</p>
          </div>)}
      <header><strong>Installed build</strong><StatusBadge tone={(isPaper ? installedPaperBuild?.selectable : isLoader ? installedLoaderBuild?.selectable : installedEvidence?.selectable) ? 'success' : 'neutral'}>{isPaper ? installedPaperBuild?.support ?? 'Unavailable' : isLoader ? installedLoaderBuild?.support ?? 'Unavailable' : installedEvidence?.support ?? 'Unavailable'}</StatusBadge></header>
      {isPaper
        ? installedPaperBuild
          ? <dl className={styles.evidenceGrid}><div><dt>Exact build</dt><dd>Paper {server.minecraftVersion} build {installedPaperBuild.id}</dd></div><div><dt>Channel</dt><dd>{installedPaperBuild.channel}</dd></div><div><dt>Integrity</dt><dd>{installedPaperBuild.hasIntegrityMetadata ? 'Official SHA-256 and size' : 'Incomplete'}</dd></div><div><dt>Certification</dt><dd>{installedPaperBuild.certification.level}</dd></div><div><dt>Source</dt><dd>{installedPaperBuild.provenance}</dd></div></dl>
          : <EmptyState title={missingInstalledBuildTitle('Paper', server.loaderVersion)} detail={!server.loaderVersion?.trim() ? 'The exact installed version was not recorded, so catalog support cannot be matched.' : catalogError || paperBuilds?.message || 'Refresh the official PaperMC catalog to resolve this installed build.'} />
        : isLoader
          ? installedLoaderBuild
            ? <dl className={styles.evidenceGrid}><div><dt>Exact combination</dt><dd>Minecraft {server.minecraftVersion} · {loaderPlatform} {installedLoaderBuild.loaderVersion}</dd></div><div><dt>Installer/launcher</dt><dd>{installedLoaderBuild.installerVersion || 'Provider default'}</dd></div><div><dt>Integrity</dt><dd>{installedLoaderBuild.hasIntegrityMetadata ? 'Provider hash verified' : loaderPlatform === 'Fabric' ? 'Official generated server launcher endpoint' : 'Incomplete'}</dd></div><div><dt>Certification</dt><dd>{installedLoaderBuild.certification.level}</dd></div><div><dt>Source</dt><dd>{installedLoaderBuild.provenance}</dd></div></dl>
            : <EmptyState title={missingInstalledBuildTitle(loaderPlatform, server.loaderVersion)} detail={!server.loaderVersion?.trim() ? 'The exact installed version was not recorded, so catalog support cannot be matched.' : catalogError || loaderBuilds?.message || `Refresh the official ${loaderPlatform} catalog to resolve this installed build.`} />
          : installedEvidence
          ? <VersionDetails version={installedEvidence} />
          : <EmptyState title={`Minecraft ${server.minecraftVersion} is not in the current inventory`} detail={catalogError || catalog?.message || 'Refresh the official catalog to resolve this installed version.'} />}
    </details>
    {catalog && <details className={styles.inventory}><summary>Browse {isPaper ? 'PaperMC' : loaderPlatform ?? 'Minecraft'} releases ({catalog.versions.length.toLocaleString()} versions)</summary><div><VersionBrowser catalog={catalog} value={server.minecraftVersion} readonly compact />{isLoader && loaderBuilds && <div className={styles.catalogPolicy}><div><span>Exact builds for {server.minecraftVersion}</span><strong>{loaderBuilds.builds.length.toLocaleString()}</strong></div><div><span>Installed</span><strong>{server.loaderVersion || 'Unavailable'}</strong></div><p>{loaderBuilds.stale ? 'Showing the last-known-good offline cache. ' : ''}Only builds bound to this exact Minecraft version are shown.</p></div>}</div></details>}
    <ConfirmDialog
      open={validationTarget !== null && validationTarget.serverId === pendingValidation?.serverId && validationTarget.versionId === pendingValidation.versionId}
      title={`Mark ${validationTarget?.versionName ?? 'this update'} healthy?`}
      detail={`Confirm that ${server.name} is working correctly on this exact updated version. ChunkPilot will keep the previous rollback snapshot for 30 days.`}
      confirmLabel="Mark update healthy"
      onCancel={() => setValidationTarget(null)}
      onConfirm={() => {
        if (!validationTarget || validationTarget.serverId !== pendingValidation?.serverId || validationTarget.versionId !== pendingValidation.versionId) return;
        setValidationTarget(null);
        markHealthyRequest.current?.abort();
        const controller = new AbortController();
        markHealthyRequest.current = controller;
        void command('versions.markHealthy', {
          serverId: validationTarget.serverId,
          versionId: validationTarget.versionId,
          confirmed: true
        }, controller.signal).catch(() => undefined).finally(() => {
          if (markHealthyRequest.current === controller) markHealthyRequest.current = null;
        });
      }}
    />
    <ConfirmDialog
      open={rollbackTarget !== null}
      title={`Roll back to ${rollbackTarget?.version.version ?? 'this version'}?`}
      detail={rollbackTarget
        ? `Activate the verified ${rollbackTarget.version.version} snapshot for ${server.name}? ChunkPilot will warn players, save and stop a running server, preserve the current installation in a safety snapshot, restore this target, and restart the server only if it was running.`
        : ''}
      confirmLabel="Roll back server version"
      destructive
      onCancel={() => setRollbackTarget(null)}
      onConfirm={() => {
        if (!rollbackTarget) return;
        const target = rollbackTarget;
        setRollbackTarget(null);
        void command('versions.rollback', {
          serverId: target.serverId,
          versionId: target.version.id,
          confirmed: true
        });
      }}
    />
  </div>;
}

function ServerSettingsPage({ server, initialCategory, onHelp }: { server: ServerSummary; initialCategory: string; onHelp: (id: string) => void }) {
  const received = useAppStore(state => state.snapshot!.serverSettings);
  const busyPort = useAppStore(state => state.busy.has('diagnostics.suggestPort'));
  const authoritative = received?.serverId === server.id ? received : null;
  const command = useAppStore(state => state.command);
  const [category, setCategory] = useState(initialCategory);
  const settings = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const main = settings.current?.closest('main');
    if (main) main.scrollTop = 0;
  }, [category]);
  const [baseline, setBaseline] = useState(authoritative);
  const [draft, setDraft] = useState<typeof authoritative>(() => authoritative == null ? null : new URLSearchParams(window.location.search).has('dirty') ? { ...authoritative, motd: `${authoritative.motd} Ready for Friday.` } : { ...authoritative });
  const [stagedIcon, setStagedIcon] = useState<string | null>(null);
  const [stagedIconEdit, setStagedIconEdit] = useState<IconEdit | null>(null);
  const [saving, setSaving] = useState(false);
  const [editorReset, setEditorReset] = useState(0);
  const [maximumMemoryValid, setMaximumMemoryValid] = useState(true);
  const [initialMemoryValid, setInitialMemoryValid] = useState(true);
  useEffect(() => setCategory(initialCategory), [initialCategory]);
  const dirtySettings = JSON.stringify(draft) !== JSON.stringify(baseline);
  const dirty = dirtySettings || stagedIcon !== null || !maximumMemoryValid || !initialMemoryValid;
  useEffect(() => {
    if (!dirty && authoritative) { setBaseline(authoritative); setDraft({ ...authoritative }); }
  }, [authoritative, dirty]);
  const discard = useCallback(() => {
    if (!baseline) return;
    setDraft({ ...baseline }); setStagedIcon(null); setStagedIconEdit(null); setEditorReset(value => value + 1);
    setMaximumMemoryValid(true); setInitialMemoryValid(true);
  }, [baseline]);
  useUnsavedChangesGuard(dirty, discard, 'Your server icon, MOTD, or settings changes have not been saved.');
  if (!draft || !baseline) return <EmptyState title="Settings unavailable" detail="Settings have not loaded for this server." />;
  const categories = ['Appearance', 'General', 'Gameplay', 'Resources', 'Connectivity'];
  const update = <K extends keyof typeof draft>(key: K, value: (typeof draft)[K]) => setDraft(valueDraft => valueDraft ? { ...valueDraft, [key]: value } : valueDraft);
  const motdError = validateMotd(draft.motd);
  const portError = !Number.isInteger(draft.port) || draft.port < 1 || draft.port > 65535
    ? 'Enter a port from 1 to 65535 in General.' : null;
  const memoryError = !maximumMemoryValid || !initialMemoryValid || draft.minimumRamMb < 512 || draft.minimumRamMb > draft.maximumRamMb
    ? 'Fix the memory values in Resources before saving.' : null;
  const save = async () => {
    if (motdError || memoryError || portError) return;
    setSaving(true);
    try {
      await command('settings.saveServer', { ...draft, serverId: server.id, iconPngBase64: stagedIconEdit ? null : stagedIcon?.split(',', 2)[1] ?? null, ...(stagedIconEdit ? { iconEdit: stagedIconEdit } : {}) });
      setBaseline({ ...draft }); setStagedIcon(null); setStagedIconEdit(null); setEditorReset(value => value + 1);
    } catch {
      // The store owns the user-visible error. Keep the draft and its dirty guard intact for retry.
    } finally { setSaving(false); }
  };
  return <div ref={settings} className={styles.settingsLayout}><nav className={styles.settingsNav} aria-label="Server settings categories">{categories.map(item => <button key={item} data-selected={category === item} aria-current={category === item ? 'page' : undefined} onClick={() => setCategory(item)}>{item}</button>)}</nav><div>
    {category === 'Appearance' ? <div className={appearance.appearanceStack}><section className={appearance.appearancePanel}><div className={appearance.appearanceIntro}><div><h2>Server appearance</h2><p>Your icon and message in Minecraft’s server list. Preview changes before saving.</p></div><StatusBadge tone={server.state === 'Running' && draft.motd !== baseline.motd ? 'warning' : 'neutral'}>{server.state === 'Running' && draft.motd !== baseline.motd ? 'Restart required' : 'Vanilla server list'}</StatusBadge></div><IconCropEditor serverId={server.id} serverName={server.name} savedIconUrl={server.iconUrl} stagedIconUrl={stagedIcon} resetToken={editorReset} onStagedIcon={(value, edit) => { setStagedIcon(value); setStagedIconEdit(edit ?? null); }} /><MotdEditor serverName={draft.name} serverIconUrl={stagedIcon ?? server.iconUrl} savedRaw={baseline.motd} resetToken={editorReset} onChange={value => update('motd', value)} /></section></div> : <section className={styles.settingsForm}>
      {category === 'General' && <>
        <Setting label="Server name" detail="Renaming keeps the same folder and world.">
          <div className={page.actions}><TextInput aria-label="Server name" value={draft.name} readOnly /><Button onClick={() => void command('servers.rename', { serverId: server.id })}>Rename</Button></div>
        </Setting>
        <Setting label="Server port" detail={draft.port === baseline.port
          ? 'Changing the port does not create firewall or router access.'
          : 'After saving, restart the server and share the new address. Check firewall and router rules if needed.'}>
          <div className={page.actions}>
            <TextInput aria-label="Server port" type="number" min={1} max={65535} value={draft.port || ''}
              disabled={saving || busyPort} onChange={event => update('port', Number(event.target.value))} />
            <PortSuggestion server={server} disabled={saving} onSuggest={port => update('port', port)} />
          </div>
        </Setting>
      </>}
      {category === 'Gameplay' && <><Setting label="Maximum players" detail="The slot limit reported by the server."><TextInput aria-label="Maximum players" type="number" min={1} max={1000} value={draft.maximumPlayers} onChange={event => update('maximumPlayers', Number(event.target.value))} /></Setting><Setting label="Difficulty" detail="Applied through server.properties and may require restart."><SelectInput aria-label="Difficulty" value={draft.difficulty} onChange={event => update('difficulty', event.target.value)}>{!['peaceful', 'easy', 'normal', 'hard'].includes(draft.difficulty) && <option value={draft.difficulty}>Custom value: {draft.difficulty || '(empty)'}</option>}<option value="peaceful">Peaceful</option><option value="easy">Easy</option><option value="normal">Normal</option><option value="hard">Hard</option></SelectInput></Setting><Setting label="Player versus player" detail="Allow players to damage one another."><Toggle label="Player versus player" value={draft.pvp} onChange={value => update('pvp', value)} /></Setting></>}
      {category === 'Resources' && <><Setting label="Maximum memory" detail={server.modpack ? 'Use the pack author’s recommendation and leave room for Windows.' : 'Choose a preset or enter an exact amount.'}><MemoryControl key={`maximum-${editorReset}`} valueMib={draft.maximumRamMb} onChange={value => update('maximumRamMb', value)} onValidityChange={setMaximumMemoryValid} hostTotalBytes={useAppStore.getState().snapshot?.host.totalMemoryBytes} ariaLabel="Maximum server memory" /></Setting><details className={styles.resourceAdvanced} open={!!memoryError || undefined}><summary>Advanced memory settings</summary><Setting label="Initial memory" detail="Java starts with this amount. Keep it at or below the maximum."><MemoryControl key={`initial-${editorReset}`} valueMib={draft.minimumRamMb} onChange={value => update('minimumRamMb', value)} onValidityChange={setInitialMemoryValid} hostTotalBytes={null} ariaLabel="Initial server memory" minimumMib={512} maximumMib={draft.maximumRamMb} /></Setting></details></>}
      {category === 'Connectivity' && <ConnectivitySettings server={server} onHelp={onHelp} />}
    </section>}
    {dirty && <div className={styles.sticky} role="status"><span>{portError ?? motdError ?? memoryError ?? (server.state === 'Running' && draft.motd !== baseline.motd ? 'Unsaved changes · restart required for MOTD' : 'Unsaved server settings')}</span><div className={page.actions}><Button disabled={saving || busyPort} onClick={discard}>Discard</Button><Button variant="primary" disabled={saving || busyPort || Boolean(portError) || Boolean(motdError) || Boolean(memoryError)} onClick={() => void save()}>{saving ? 'Saving…' : 'Save changes'}</Button></div></div>}
  </div></div>;
}

function ConnectivitySettings({ server, onHelp }: { server: ServerSummary; onHelp: (id: string) => void }) {
  const connectivity = useAppStore(state => state.snapshot?.connectivity);
  const command = useAppStore(state => state.command);
  const busy = useAppStore(state => state.busy);
  const [confirmStop, setConfirmStop] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [confirmBinding, setConfirmBinding] = useState(false);
  if (!connectivity || connectivity.serverId !== server.id)
    return <EmptyState title="Connectivity unavailable" detail="ChunkPilot has not received authoritative networking state for this server." />;
  const modes: { id: ConnectivitySnapshot['mode']; title: string; detail: string; icon: typeof Wifi }[] = [
    { id: 'ThisComputerOnly', title: 'Local only', detail: 'Only this computer, after applying the binding.', icon: ServerIcon },
    { id: 'HomeNetwork', title: 'LAN', detail: 'People on the same Wi-Fi or wired network.', icon: Wifi },
    { id: 'PortForwarding', title: 'Internet', detail: 'Friends outside your home, after deliberate setup.', icon: Globe2 }
  ];
  const setMode = (mode: ConnectivitySnapshot['mode']) => void command('connectivity.setMode', { serverId: server.id, mode });
  const focusConsent = (id: string) => document.getElementById(id)?.focus();
  const { router, firewall } = connectivity;
  const direct = connectivity.mode === 'PortForwarding';
  const routerProblem = ['Conflict', 'Unavailable', 'Undetermined', 'NeedsAttention'].includes(router.phase);
  const routerReady = router.enabled && ['Active', 'Inactive'].includes(router.phase) && !router.canRetryCleanup;
  const firewallReady = firewall.configured;
  const sharingConfigured = direct && firewallReady && routerReady;
  const setupBusy = router.busy || firewall.busy || busy.has('servers.start') ||
    [...busy].some(name => name.startsWith('connectivity.'));
  const setupAction = () => {
    const args = { serverId: server.id };
    if (!direct) return { label: 'Set up Internet access', run: () => setMode('PortForwarding') };
    if (router.canRetryCleanup)
      return { label: 'Retry router cleanup', run: () => command('connectivity.router.retry', args) };
    if (!firewallReady) {
      if (firewall.consentRequired) return { label: 'Review Windows approval', run: () => focusConsent('firewall-consent') };
      if (firewall.primaryAction) return { label: 'Continue Windows setup', run: () => command('connectivity.firewall.primary', args) };
      return { label: 'Firewall help', run: () => onHelp('windows-firewall-needs-attention') };
    }
    if (!routerReady) {
      if (router.consentRequired) return { label: 'Review router approval', run: () => focusConsent('router-consent') };
      if (router.canCheck) return { label: routerProblem ? 'Retry router check' : 'Continue router setup',
        run: () => command('connectivity.router.check', args) };
      return { label: 'Router help', run: () => onHelp('router-port-forwarding-needs-attention') };
    }
    if (server.state === 'Stopped' || server.state === 'Crashed')
      return { label: 'Start server', run: () => command('servers.start', args) };
    return null;
  };
  const mainAction = setupAction();
  const setupSteps = [
    { label: 'Allow through Windows', done: firewallReady, active: !firewallReady && (connectivity.firewall.busy || connectivity.firewall.consentRequired), state: connectivity.firewall.configured ? 'Ready' : connectivity.firewall.busy ? 'In progress' : connectivity.firewall.consentRequired ? 'Approval needed' : 'Not set up' },
    { label: 'Set up router', done: routerReady, active: router.busy || router.consentRequired, state: router.busy ? 'In progress' : router.consentRequired ? 'Approval needed' : routerReady ? 'Ready' : routerProblem || router.canRetryCleanup ? router.badge : 'Not set up' },
    { label: 'Keep server running', done: server.state === 'Running', active: server.state === 'Starting', state: server.state === 'Stopped' ? 'Server stopped' : server.state }
  ];
  return <div className={styles.connectivityPage}>
    <header className={styles.connectivityHeader}><h2>Who can join?</h2></header>
    <div className={styles.modeGrid} aria-label="Connection method">{modes.map(mode => <button key={mode.id} data-selected={connectivity.mode === mode.id} onClick={() => setMode(mode.id)} disabled={busy.has('connectivity.setMode')}><mode.icon size={17} /><span><strong>{mode.title}</strong><small>{mode.detail}</small></span><i aria-hidden="true" /></button>)}</div>
    {server.connection.requestedAudienceNotApplied && <section className={styles.inlineConsent}>
      <strong>The selected audience is not applied to the server binding</strong>
      <p>{server.connection.bindingApplyUnavailableReason || 'Review and apply this change deliberately. Choosing an audience alone does not change the server listener.'}</p>
      <Button variant="primary" disabled={!server.connection.canApplyBinding || busy.has('connectivity.applyBinding')} onClick={() => setConfirmBinding(true)}>{busy.has('connectivity.applyBinding') ? 'Applying binding…' : server.state === 'Running' ? 'Apply binding and restart' : 'Apply server binding'}</Button>
    </section>}
    <section className={styles.internetPrompt}><Globe2 size={20} /><div><strong>{sharingConfigured ? 'Internet sharing is configured' : connectivity.mode === 'PortForwarding' ? 'Finish Internet setup' : 'Let friends outside your home join'}</strong><p>{sharingConfigured ? 'Ask a friend to test the address from another network.' : 'Windows and router changes need your approval. Checking the router alone opens no ports.'}</p></div>{mainAction ? <Button variant="primary" disabled={setupBusy} onClick={() => void mainAction.run()}>{setupBusy ? 'Working…' : mainAction.label}</Button> : <StatusBadge tone="success">Configured</StatusBadge>}</section>
    {connectivity.mode === 'PortForwarding' && <div className={styles.setupStepper} aria-label="Internet setup progress">{setupSteps.map((step, index) => <div key={step.label} data-complete={step.done || undefined} data-active={step.active || undefined}><span>{step.done ? <Check size={12} /> : index + 1}</span><div><strong>{step.label}</strong><small>{step.state}</small></div></div>)}</div>}
    {direct && (routerProblem || router.upstreamNotice || router.canRetryCleanup) &&
      <section role="status" className={styles.networkNotice}>
        <strong>{router.title}</strong>
        <p>{router.summary}</p>
        {router.upstreamNotice && <p>{router.upstreamNotice}</p>}
        <div className={page.actions}>
          <Button onClick={() => onHelp(router.upstreamNotice ? 'cgnat-or-double-nat' : 'router-port-forwarding-needs-attention')}>Connection options</Button>
          <Button variant="subtle" onClick={() => onHelp('starlink-and-shared-internet')}>Using Starlink?</Button>
        </div>
      </section>}
    <section className={styles.addressSection}><ConnectionSummary server={server} connectivity={connectivity} /></section>
    {connectivity.mode === 'PortForwarding' && <>
      {connectivity.firewall.consentRequired && <div id="firewall-consent" tabIndex={-1} className={styles.inlineConsent}><strong>{connectivity.firewall.consentTitle}</strong><p>{connectivity.firewall.consentMessage}</p><div className={page.actions}><Button onClick={() => void command('connectivity.firewall.cancelConsent', { serverId: server.id })}>Cancel</Button><Button variant="primary" onClick={() => void command('connectivity.firewall.confirm', { serverId: server.id, confirmed: true })}>Continue to Windows approval</Button></div></div>}
      {connectivity.router.consentRequired && <div id="router-consent" tabIndex={-1} className={styles.inlineConsent}><strong>Open this server port on your router?</strong>{connectivity.router.consentPoints.map(point => <p key={point}>{point}</p>)}<div className={page.actions}><Button onClick={() => void command('connectivity.router.cancelConsent', { serverId: server.id })}>Not now</Button><Button variant="primary" onClick={() => void command('connectivity.router.confirm', { serverId: server.id, confirmed: true })}>Turn on Internet hosting</Button></div></div>}
      <details className={styles.networkDetails}><summary>Advanced networking actions and details</summary>
        <section className={styles.connectivitySection}><div className={styles.sectionHeading}><div><h3>Windows Firewall</h3><p>One exact ChunkPilot-owned rule for this server.</p></div><StatusBadge tone={connectivity.firewall.tone}>{connectivity.firewall.badge}</StatusBadge></div><div className={styles.connectionBody}><div><strong>{connectivity.firewall.title}</strong><p>{connectivity.firewall.summary}</p></div><div className={page.actions}>{connectivity.firewall.canCancel && <Button onClick={() => void command('connectivity.firewall.cancel', { serverId: server.id })}>Cancel</Button>}{connectivity.firewall.secondaryAction && <Button onClick={() => void command('connectivity.firewall.secondary', { serverId: server.id })}>{connectivity.firewall.secondaryAction}</Button>}{connectivity.firewall.primaryAction && <Button onClick={() => void command('connectivity.firewall.primary', { serverId: server.id })}>{connectivity.firewall.primaryAction}</Button>}{connectivity.firewall.canRemove && <Button variant="danger" onClick={() => setConfirmRemove(true)}>Remove rule</Button>}</div></div></section>
        <section className={styles.connectivitySection}><div className={styles.sectionHeading}><div><h3>Automatic router setup</h3><p>Only the exact mapping owned by this server.</p></div><StatusBadge tone={connectivity.router.tone}>{connectivity.router.badge}</StatusBadge></div><div className={styles.connectionBody}><div><strong>{connectivity.router.title}</strong><p>{connectivity.router.summary}</p>{connectivity.router.upstreamNotice && <p className={styles.warningCopy}>{connectivity.router.upstreamNotice}</p>}</div><div className={page.actions}>{connectivity.router.canCancel && <Button onClick={() => void command('connectivity.router.cancel', { serverId: server.id })}>Cancel</Button>}{connectivity.router.canRetryCleanup && <Button onClick={() => void command('connectivity.router.retry', { serverId: server.id })}>Retry cleanup</Button>}{connectivity.router.canCheck && <Button onClick={() => void command('connectivity.router.check', { serverId: server.id })}>Check router</Button>}{connectivity.router.canStop && <Button variant="danger" onClick={() => setConfirmStop(true)}>Stop sharing</Button>}</div></div></section>
        <section className={styles.connectivitySection}><div className={styles.sectionHeading}><div><h3>Optional outside-in diagnostic</h3><p>A point-in-time diagnostic only; it is not part of normal setup or persistent status.</p></div><StatusBadge tone={connectivity.external.tone}>{connectivity.external.badge}</StatusBadge></div><div className={styles.connectionBody}><div><strong>{connectivity.external.title}</strong><p>{connectivity.external.summary}</p></div><div className={page.actions}>{connectivity.external.canCancel ? <Button onClick={() => void command('connectivity.external.cancel', { serverId: server.id })}>Cancel diagnostic</Button> : <Button disabled={!connectivity.external.canCheck} onClick={() => void command('connectivity.external.check', { serverId: server.id })}>Run optional diagnostic</Button>}</div></div></section>
        <div className={styles.detailGrid}><Detail label="Router method" value={connectivity.router.mechanism} /><Detail label="Transport" value={connectivity.router.transport} /><Detail label="Gateway" value={connectivity.router.gateway} /><Detail label="Internal endpoint" value={connectivity.router.internalEndpoint} /><Detail label="External port" value={connectivity.router.externalPort} /><Detail label="Lease" value={connectivity.router.lease} /><Detail label="Router address class" value={connectivity.router.addressClass} /><Detail label="Router last checked" value={connectivity.router.lastChecked} /><Detail label="Firewall network" value={connectivity.firewall.network} /><Detail label="Firewall profile" value={connectivity.firewall.profile} /><Detail label="Firewall target" value={connectivity.firewall.port} /><Detail label="Firewall last checked" value={connectivity.firewall.lastChecked} /><Detail label="Externally observed" value={connectivity.external.observedAddress} /><Detail label="Router reported" value={connectivity.external.routerAddress} /><Detail label="Outside-in timing" value={connectivity.external.connectTime} /><Detail label="Outside-in checked" value={connectivity.external.checkedAt} /></div><p>{connectivity.router.detail}</p><p>{connectivity.firewall.detail}</p><p>{connectivity.external.detail}</p></details>
    </>}
    <ConfirmDialog open={confirmStop} title="Stop Internet sharing?" detail="ChunkPilot will remove only the router mapping it can prove it owns. The server and Windows Firewall configuration remain unchanged." confirmLabel="Stop sharing" destructive onCancel={() => setConfirmStop(false)} onConfirm={() => { setConfirmStop(false); void command('connectivity.router.stop', { serverId: server.id, confirmed: true }); }} />
    <ConfirmDialog open={confirmRemove} title="Remove Windows Firewall access?" detail="ChunkPilot will remove only the exact firewall rule it can prove it created. The server folder and router setup remain unchanged." confirmLabel="Remove rule" destructive onCancel={() => setConfirmRemove(false)} onConfirm={() => { setConfirmRemove(false); void command('connectivity.firewall.remove', { serverId: server.id, confirmed: true }); }} />
    <ConfirmDialog open={confirmBinding} title="Apply the selected server binding?"
      detail={`${connectivity.mode === 'ThisComputerOnly' ? 'This sets server-ip to the local loopback address so only this computer can connect.' : 'This sets server-ip to all interfaces. Existing firewall or router rules may already permit other computers or the Internet to connect.'} No firewall or router rules are added. ${server.state === 'Running' ? 'The running server will be saved, stopped, and restarted deliberately.' : 'The stopped server will stay stopped; the change takes effect at its next start.'}`}
      confirmLabel={server.state === 'Running' ? 'Apply and restart server' : 'Apply binding'} destructive onCancel={() => setConfirmBinding(false)}
      onConfirm={() => { setConfirmBinding(false); if (server.connection.canApplyBinding) void command('connectivity.applyBinding', { serverId: server.id, mode: connectivity.mode, confirmed: true, restartIfRunning: server.state === 'Running' }); }} />
  </div>;
}

function clientRequirementLabel(value: PluginProject['clientRequirement'] | PluginRelease['clientRequirement'] | undefined): string {
  switch (value) {
    case 'ClientAndServer': return 'Friends need this mod too';
    case 'ClientOptional': return 'Optional for friends';
    case 'ServerOnly': return 'Server only';
    case 'ClientOnly': return 'Client only — cannot install here';
    default: return 'Client requirement unknown';
  }
}

function Detail({ label, value }: { label: string; value: string }) { return <div><span>{label}</span><strong>{value || 'Unavailable'}</strong></div>; }

function Setting({ label, detail, children }: { label: string; detail: string; children: ReactNode }) { return <div className={styles.settingRow}><div><strong>{label}</strong><p>{detail}</p></div><div>{children}</div></div>; }
function Toggle({ label, value, onChange }: { label: string; value: boolean; onChange: (value: boolean) => void }) { return <button type="button" className={page.toggle} data-checked={value} role="switch" aria-label={label} aria-checked={value} onClick={() => onChange(!value)} />; }
