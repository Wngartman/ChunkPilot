// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NavigationGuardProvider } from '../app/NavigationGuard';
import type { BridgeAdapter } from '../bridge/client';
import type { BridgeMethod } from '../bridge/types';
import { FixtureBridge, fixtures } from '../fixtures/catalog';
import { useAppStore } from '../state/store';
import { ServerWorkspace } from './ServerWorkspace';

const calls: { method: BridgeMethod; params: Record<string, unknown> }[] = [];

beforeEach(() => {
  calls.length = 0;
  window.history.replaceState({}, '', '/?fixture=modpack&page=servers&tab=content');
  const fixture = new FixtureBridge('modpack');
  const bridge: BridgeAdapter = {
    request: async <T,>(method: BridgeMethod, params: Record<string, unknown> = {}) => {
      calls.push({ method, params });
      return fixture.request<T>(method, params);
    },
    subscribe: listener => fixture.subscribe(listener),
    dispose: () => fixture.dispose()
  };
  useAppStore.setState({ snapshot: structuredClone(fixtures.modpack), bridge, busy: new Set(), pendingOperations: new Map(), completedOperations: new Set(), error: null });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('installed modpack workspace', () => {
  it('keeps local archive identifiers out of the header and never claims a provider link', () => {
    const snapshot = structuredClone(fixtures.modpack);
    const server = snapshot.servers[0];
    const hash = 'AB'.repeat(32);
    server.modpack = { provider: 'LocalPackageHistory', projectName: server.name, projectId: server.name, versionName: '', versionId: hash };
    snapshot.update = { ...snapshot.update!, installedVersionName: '', status: 'Up to date' };
    useAppStore.setState({ snapshot });
    render(<NavigationGuardProvider><ServerWorkspace serverId={server.id} /></NavigationGuardProvider>);
    expect(screen.getByText('Local archive')).toBeTruthy();
    expect(screen.getByText(hash).closest('details')?.open).toBe(false);
    expect(screen.queryByText(/Exact release linked|Verified pack identity|LocalPackageHistory|Up to date/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Check pack release' })).toBeNull();
  });

  it('pages large inventories and resets the page on filename and version searches', async () => {
    const snapshot = structuredClone(fixtures.modpack);
    snapshot.plugins = Array.from({ length: 121 }, (_, i) => ({
      ...snapshot.plugins[0], name: `Mod ${i}`, version: `4.0.${i}`, fileName: `addon-${i}.jar`, relativePath: `mods/addon-${i}.jar`
    }));
    useAppStore.setState({ snapshot });
    render(<NavigationGuardProvider><ServerWorkspace serverId={snapshot.servers[0].id} /></NavigationGuardProvider>);
    fireEvent.click(screen.getByText('Installed mods · 121'));
    const search = await screen.findByRole('searchbox', { name: 'Search installed mods' });
    expect(screen.getAllByRole('row')).toHaveLength(51);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('51–100 of 121')).toBeTruthy();
    fireEvent.change(search, { target: { value: 'ADDON-120.jar' } });
    expect(screen.getByText('Mod 120')).toBeTruthy();
    fireEvent.change(search, { target: { value: '4.0.99' } });
    expect(screen.getByText('Mod 99')).toBeTruthy();
    fireEvent.change(search, { target: { value: 'missing' } });
    expect(screen.getByText('No matches')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(screen.getByText('1–50 of 121')).toBeTruthy();
  });

  it('exposes read-only installed mods without individual mutations or provider lookups', async () => {
    const current = useAppStore.getState().snapshot!;
    render(<NavigationGuardProvider><ServerWorkspace serverId={current.servers[0].id} /></NavigationGuardProvider>);
    const summary = screen.getByText('Installed mods · 2');
    expect(screen.queryByText('Lithium')).toBeNull();
    fireEvent.click(summary);
    expect(await screen.findByText('Lithium')).toBeTruthy();
    expect(screen.getByText(/Per-file pack ownership is not available/)).toBeTruthy();
    for (const name of ['Configure', 'Enable', 'Disable', 'Remove', 'Browse', 'Check updates'])
      expect(screen.queryByRole('button', { name })).toBeNull();
    expect(calls.some(call => call.method.startsWith('mods.'))).toBe(false);
    expect(screen.queryByText(/shows pack-managed and user-added/)).toBeNull();
  });

  it('does not present an unchecked provider as up to date or invent a pack name from the server alias', () => {
    const snapshot = structuredClone(fixtures.modpack);
    const server = snapshot.servers[0];
    server.name = 'My renamed game night';
    server.modpack = { provider: 'CurseForge', projectId: '1605376', projectName: '', versionId: '8699911', versionName: '' };
    snapshot.update = { ...snapshot.update!, status: 'Not checked', detail: '', checkedAt: null, installedVersionName: '' };
    useAppStore.setState({ snapshot });
    const { container } = render(<NavigationGuardProvider><ServerWorkspace serverId={server.id} /></NavigationGuardProvider>);

    expect(screen.getAllByText('CurseForge project 1605376').length).toBeGreaterThan(0);
    expect(screen.getByText('File 8699911')).toBeTruthy();
    expect(screen.getByText('Check for a newer compatible release.')).toBeTruthy();
    expect(screen.queryByText(/latest confirmed provider release/)).toBeNull();
    expect(container.querySelector('[data-tone="neutral"]')).toBeTruthy();
  });

  it('keeps an unavailable provider check distinct from a successful up-to-date check', () => {
    const snapshot = structuredClone(fixtures.modpack);
    snapshot.update = { ...snapshot.update!, status: 'Provider unavailable', detail: '', checkedAt: '2026-09-14T21:00:00Z' };
    useAppStore.setState({ snapshot });
    const { container } = render(<NavigationGuardProvider><ServerWorkspace serverId={snapshot.servers[0].id} /></NavigationGuardProvider>);

    expect(screen.getByText(/did not establish whether this installed release is current/)).toBeTruthy();
    expect(container.querySelector('[data-tone="warning"]')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Install pack / })).toBeNull();
  });

  it('rejects an install flag when the target is the already-installed exact pack file', () => {
    const snapshot = structuredClone(fixtures.modpack);
    snapshot.update = { ...snapshot.update!, status: 'Update available', canInstall: true,
      targetVersionId: snapshot.servers[0].modpack!.versionId };
    useAppStore.setState({ snapshot });
    render(<NavigationGuardProvider><ServerWorkspace serverId={snapshot.servers[0].id} /></NavigationGuardProvider>);
    expect(screen.queryByRole('button', { name: /^Install pack / })).toBeNull();
  });

  it('does not offer the already-installed release even if a stale renderer flag says it is installable', () => {
    const snapshot = structuredClone(fixtures.modpack);
    snapshot.update = { ...snapshot.update!, status: 'Up to date', canInstall: true };
    useAppStore.setState({ snapshot });
    const server = snapshot.servers[0];

    render(<NavigationGuardProvider><ServerWorkspace serverId={server.id} /></NavigationGuardProvider>);

    expect(screen.getByText('Up to date')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Install pack / })).toBeNull();
  });

  it('uses exact pack identity and whole-pack update actions', async () => {
    const server = useAppStore.getState().snapshot!.servers[0];
    render(<NavigationGuardProvider><ServerWorkspace serverId={server.id} /></NavigationGuardProvider>);

    expect(screen.getByRole('button', { name: 'Modpack' })).toBeTruthy();
    expect(screen.getAllByText('Adventure Ridge Pack').length).toBeGreaterThan(0);
    expect(screen.getByText('Whole pack release')).toBeTruthy();
    expect(screen.getByText(/Mods update together with the pack/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Check pack release' }));
    await waitFor(() => expect(calls).toContainEqual({ method: 'versions.check', params: { serverId: server.id } }));
    expect(calls.some(call => call.method.startsWith('mods.install'))).toBe(false);
  });

  it('confirms an update in the WebUI and keeps native execution deferred', async () => {
    const snapshot = structuredClone(fixtures.modpack);
    snapshot.update = {
      ...snapshot.update!,
      status: 'Update available',
      detail: 'A compatible exact provider release is available.',
      latestVersionName: '2.5.0',
      targetVersionId: 'release-2.5.0',
      targetPublishedAt: '2026-08-20T12:00:00Z',
      downloadSizeBytes: 31_457_280,
      compatibilityReasons: ['Exact Minecraft and loader versions match.'],
      canInstall: true
    };
    useAppStore.setState({ snapshot });
    const server = snapshot.servers[0];
    render(<NavigationGuardProvider><ServerWorkspace serverId={server.id} /></NavigationGuardProvider>);

    fireEvent.click(screen.getByRole('button', { name: 'Install pack 2.5.0' }));
    expect(screen.getByRole('dialog', { name: 'Install 2.5.0?' })).toBeTruthy();
    expect(screen.getByText('Exact Minecraft and loader versions match.')).toBeTruthy();
    expect(calls.some(call => call.method === 'versions.install')).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Install update' }));
    await waitFor(() => expect(calls.some(call => call.method === 'versions.install' &&
      call.params.serverId === server.id && call.params.targetVersionId === 'release-2.5.0')).toBe(true));
  });

  it('requires one explicit bounded decision per migration conflict and resubmits the fenced review', async () => {
    vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValue('77777777-7777-4777-8777-777777777777');
    const snapshot = structuredClone(fixtures.modpack);
    const server = snapshot.servers[0];
    snapshot.update = {
      ...snapshot.update!,
      status: 'Update available',
      targetVersionId: 'release-2.5.0',
      latestVersionName: '2.5.0',
      canInstall: true,
      operationState: 'PlanningMigration',
      migrationReview: {
        reviewOperationId: '66666666-6666-4666-8666-666666666666',
        serverId: server.id,
        targetVersionId: 'release-2.5.0',
        conflictCount: 2,
        changeCount: 3,
        conflicts: ['config/a.toml', 'mods/removed.jar'],
        changes: [
          { relativePath: 'config/a.toml', ownership: 'Unknown', change: 'Kept local modification pending review', reason: 'Installed and target values differ.', oldSha256: 'old-a', newSha256: 'new-a', requiresResolution: true },
          { relativePath: 'mods/removed.jar', ownership: 'PackManaged', change: 'Removed from active pack', reason: 'The target pack removed this JAR.', oldSha256: 'old-b', newSha256: '', requiresResolution: true },
          { relativePath: 'mods/new.jar', ownership: 'PackManaged', change: 'Added by new pack', reason: 'The target pack introduced this file.', oldSha256: '', newSha256: 'new-c', requiresResolution: false }
        ],
        truncated: false,
        canResolve: true,
        detail: 'Choose one explicit result for every conflict.'
      }
    };
    useAppStore.setState({ snapshot });
    render(<NavigationGuardProvider><ServerWorkspace serverId={server.id} /></NavigationGuardProvider>);

    expect(screen.getByRole('dialog', { name: 'Review 2 update conflicts' })).toBeTruthy();
    const continueButton = screen.getByRole('button', { name: 'Continue update' });
    expect((continueButton as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByRole('combobox', { name: 'Decision for config/a.toml' }), { target: { value: 'KeepOld' } });
    expect((continueButton as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByRole('combobox', { name: 'Decision for mods/removed.jar' }), { target: { value: 'NewBaseline' } });
    expect((continueButton as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(continueButton);

    await waitFor(() => expect(calls).toContainEqual({
      method: 'versions.install',
      params: {
        serverId: server.id,
        operationId: '77777777-7777-4777-8777-777777777777',
        targetVersionId: 'release-2.5.0',
        reviewedOperationId: '66666666-6666-4666-8666-666666666666',
        confirmedMigrationWarnings: true,
        migrationResolutions: { 'config/a.toml': 'KeepOld', 'mods/removed.jar': 'NewBaseline' }
      }
    }));
  });
});
