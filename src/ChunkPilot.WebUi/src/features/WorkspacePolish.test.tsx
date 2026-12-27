// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NavigationGuardProvider } from '../app/NavigationGuard';
import type { BridgeAdapter } from '../bridge/client';
import type { TextFileContent } from '../bridge/types';
import { FixtureBridge, fixtures } from '../fixtures/catalog';
import { useAppStore } from '../state/store';
import { ActivityPage, AutomationPage } from './Pages';
import { SettingsPage } from './SettingsPage';
import { ServerWorkspace } from './ServerWorkspace';

beforeEach(() => {
  window.history.replaceState({}, '', '/');
  useAppStore.setState({ snapshot: structuredClone(fixtures.several), bridge: new FixtureBridge('several'), busy: new Set(), error: null });
});
afterEach(cleanup);

it('filters failures by their actual error and opens the correct server', () => {
  const snapshot = structuredClone(fixtures.several);
  const server = snapshot.servers[1];
  snapshot.activity[1] = { ...snapshot.activity[1], serverId: server.id, result: 'Failed', error: 'Port 25565 busy' };
  useAppStore.setState({ snapshot });
  const open = vi.fn();
  render(<ActivityPage onOpenServer={open} />);
  fireEvent.click(screen.getByRole('button', { name: 'Errors only' }));
  expect(screen.queryByText('Completed')).toBeNull();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '25565' } });
  expect(screen.getByText('Port 25565 busy')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: server.name }));
  expect(open).toHaveBeenCalledWith(server);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'missing' } });
  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
  expect(screen.getByText('Completed')).toBeTruthy();
});

it('finds settings by control name and preserves edits through filtering', () => {
  render(<NavigationGuardProvider><SettingsPage /></NavigationGuardProvider>);
  const search = screen.getByRole('searchbox');
  fireEvent.click(screen.getByRole('switch', { name: 'Start minimized' }));
  fireEvent.change(search, { target: { value: 'motion' } });
  expect(screen.getByRole('switch', { name: 'Reduced motion' })).toBeTruthy();
  fireEvent.change(search, { target: { value: 'curseforge' } });
  expect(screen.getByText('CurseForge access')).toBeTruthy();
  expect(screen.getByRole('switch', { name: 'Start minimized' }).getAttribute('aria-checked')).toBe('true');
});

it('scopes schedule removal and prevents invalid repeat intervals', () => {
  const snapshot = structuredClone(fixtures.several);
  const other = snapshot.servers[1];
  snapshot.schedules.push({ ...snapshot.schedules[0], name: 'Unrelated task', serverId: other.id });
  useAppStore.setState({ snapshot });
  render(<AutomationPage />);
  expect(screen.queryByText('Unrelated task')).toBeNull();
  const interval = screen.getByRole('spinbutton');
  for (const value of ['', '0', '0.5', '525601']) {
    fireEvent.change(interval, { target: { value } });
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Create schedule' }).disabled).toBe(true);
  }
  fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
  expect(screen.getByRole('alertdialog')).toBeTruthy();
  act(() => useAppStore.setState({ snapshot: { ...snapshot, selectedServerId: other.id } }));
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(screen.getByText('Unrelated task')).toBeTruthy();
  expect(screen.queryByText(snapshot.schedules[0].name)).toBeNull();
});

it('keeps console text and version evidence out of the overview until requested', async () => {
  const id = fixtures.several.servers[0].id;
  render(<NavigationGuardProvider><ServerWorkspace serverId={id} /></NavigationGuardProvider>);
  const summary = screen.getByText('Show latest messages');
  expect(summary.closest('details')?.open).toBe(false);
  fireEvent.click(summary);
  expect(summary.closest('details')?.open).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: /^Version / }));
  const advanced = await screen.findByText('Advanced version details');
  expect(advanced.closest('details')?.open).toBe(false);
  fireEvent.click(advanced);
  expect(advanced.closest('details')?.open).toBe(true);
});

it('falls back to Overview and omits shortcuts to unavailable tools', () => {
  window.history.replaceState({}, '', '/?tab=players');
  const snapshot = structuredClone(fixtures.terraria);
  Object.assign(snapshot.servers[0].capabilities, { console: false, backups: false, versions: false });
  useAppStore.setState({ snapshot, bridge: new FixtureBridge('terraria') });
  render(<NavigationGuardProvider><ServerWorkspace serverId={snapshot.servers[0].id} /></NavigationGuardProvider>);
  expect(screen.getByRole('button', { name: 'Overview' }).getAttribute('aria-current')).toBe('page');
  expect(screen.queryByRole('button', { name: /^(Players|Content|Backups?|Last backup|Versions?|Open console|Console)\b/i })).toBeNull();
  expect(screen.queryByText('Minecraft Not applicable')).toBeNull();
});

it('links the vanilla datapack page to its server folder and troubleshooting guide', () => {
  window.history.replaceState({}, '', '/?tab=content');
  const snapshot = structuredClone(fixtures.running);
  const openHelp = vi.fn();
  const bridge = new FixtureBridge('running');
  const request = vi.spyOn(bridge, 'request');
  useAppStore.setState({ snapshot, bridge });
  render(<NavigationGuardProvider><ServerWorkspace serverId={snapshot.servers[0].id} onOpenHelp={openHelp} /></NavigationGuardProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'Open server folder' }));
  expect(request).toHaveBeenCalledWith('servers.openFolder', { serverId: snapshot.servers[0].id }, undefined);
  fireEvent.click(screen.getByRole('button', { name: 'Troubleshoot datapacks' }));
  expect(openHelp).toHaveBeenCalledWith('world-datapack');
});

it.each([false, true])('uses the saved file revision on the next edit and detects a concurrent change (%s)', async conflict => {
  window.history.replaceState({}, '', '/?tab=files');
  const snapshot = structuredClone(fixtures.running);
  let file: TextFileContent = { relativePath: 'server.properties', content: 'original', encodingName: 'utf-8',
    hasBom: false, lineEnding: '\r\n', loadedSha256: 'base', loadedLastWriteAt: null };
  const writes: TextFileContent[] = [];
  const bridge: BridgeAdapter = {
    request: async <T,>(method: string, params: Record<string, unknown> = {}) => {
      if (method === 'files.read') return file as T;
      if (method === 'files.write') {
        const input = params.file as TextFileContent;
        writes.push(input);
        file = { ...input, content: conflict ? 'external' : input.content, loadedSha256: 'new-revision' };
      }
      return { success: true } as T;
    },
    subscribe: () => () => undefined, dispose: () => undefined
  };
  useAppStore.setState({ snapshot, bridge });
  render(<NavigationGuardProvider><ServerWorkspace serverId={snapshot.servers[0].id} /></NavigationGuardProvider>);
  fireEvent.click(within(screen.getByRole('table')).getByRole('button', { name: 'server.properties' }));
  const panel = within(await screen.findByRole('region', { name: 'File editor' }));
  const editor = panel.getByRole('textbox', { name: 'Edit server.properties' });
  fireEvent.change(editor, { target: { value: 'a=1\nb=2' } });
  fireEvent.click(panel.getByRole('button', { name: 'Save file' }));
  await waitFor(() => expect(screen.getByText(conflict ? /file changed after saving/ : 'Saved')).toBeTruthy());
  expect(writes[0].content).toBe('a=1\r\nb=2');
  if (conflict) {
    expect((editor as HTMLTextAreaElement).value).toBe('a=1\nb=2');
    fireEvent.click(panel.getByRole('button', { name: 'Close editor' }));
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    return;
  }
  fireEvent.change(editor, { target: { value: 'a=3' } });
  fireEvent.click(panel.getByRole('button', { name: 'Save file' }));
  await screen.findByText('Saved');
  expect(writes.map(item => item.loadedSha256)).toEqual(['base', 'new-revision']);
  fireEvent.click(panel.getByRole('button', { name: 'Close editor' }));
  expect(screen.queryByRole('textbox', { name: 'Edit server.properties' })).toBeNull();
});
