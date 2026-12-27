// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NavigationGuardProvider } from '../app/NavigationGuard';
import type { BridgeAdapter } from '../bridge/client';
import { fixtures } from '../fixtures/catalog';
import { useAppStore } from '../state/store';
import { ServerWorkspace } from './ServerWorkspace';

const bridge: BridgeAdapter = { request: async <T,>() => ({ accepted: true }) as T, subscribe: () => () => undefined, dispose: () => undefined };

beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState({}, '', '/?tab=overview');
  useAppStore.setState({ snapshot: structuredClone(fixtures.attention), bridge, busy: new Set(), error: null });
});
afterEach(cleanup);

describe('native server health issues', () => {
  it('exposes the actual report and keeps the proposed change behind explicit review', async () => {
    const snapshot = structuredClone(fixtures['heap-crash']);
    const server = snapshot.servers[0];
    const request = vi.fn(async (method: string) => method === 'diagnostics.applyMemory'
      ? { serverId: server.id, maximumRamMb: 7680 } : { accepted: true });
    useAppStore.setState({ snapshot, bridge: { ...bridge, request: request as BridgeAdapter['request'] } });
    render(<NavigationGuardProvider><ServerWorkspace serverId={server.id} /></NavigationGuardProvider>);
    expect(screen.getByText('The server ran out of memory')).toBeTruthy();
    expect(screen.queryByText('No performance data')).toBeNull();
    expect(screen.queryByText('How to join')).toBeNull();
    expect(screen.getByRole('button', { name: 'Run diagnostics' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'View analysis' }));
    const advanced = screen.getByText('Technical details and log excerpts');
    expect(advanced.closest('details')?.open).toBe(false);
    fireEvent.click(advanced);
    expect(advanced.closest('details')?.open).toBe(true);
    expect(screen.getByRole('heading', { name: 'Local evidence' })).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Review RAM change' }));
    expect(screen.getByText(/from 6 GB to 7.5 GB/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(request.mock.calls.some(([method]) => method === 'diagnostics.applyMemory')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Review RAM change' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply 7.5 GB' }));
    expect(await screen.findByText(/Maximum RAM saved at 7.5 GB/)).toBeTruthy();
    expect(request).toHaveBeenCalledWith('diagnostics.applyMemory', {
      serverId: server.id, reportId: server.crashAnalysis!.reportId, currentMb: 6144, proposedMb: 7680, confirmed: true
    }, undefined);
    expect(request.mock.calls.some(([method]) => method === 'servers.start' || method === 'settings.saveServer')).toBe(false);
  });

  it('refuses stale server diagnostics and never sends an external probe', async () => {
    const snapshot = structuredClone(fixtures.running);
    const server = snapshot.servers[0];
    const request = vi.fn(async (method: string) => method === 'diagnostics.scan'
      ? { serverId: 'other', checks: 5, findings: [{ title: 'Other server error' }] }
      : { serverId: server.id, process: 'Pass', listener: 'Pass', status: 'Pass', firewall: 'Unavailable', detail: 'Local status received' });
    useAppStore.setState({ snapshot, bridge: { ...bridge, request: request as BridgeAdapter['request'] } });
    render(<NavigationGuardProvider><ServerWorkspace serverId={server.id} /></NavigationGuardProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'Run diagnostics' }));
    await waitFor(() => expect(screen.getByText(/Scan incomplete/)).toBeTruthy());
    expect(screen.queryByText('Other server error')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Test local connection' }));
    expect(await screen.findByText(/Local status passed/)).toBeTruthy();
    expect(request).toHaveBeenCalledWith('diagnostics.localConnection', { serverId: server.id }, undefined);
    expect(request.mock.calls.some(([method]) => method.includes('external'))).toBe(false);
  });

  it('prepares a new port for review without changing the server or its router', async () => {
    const server = useAppStore.getState().snapshot!.servers[0];
    const request = vi.fn(async (method: string) => method === 'diagnostics.suggestPort'
      ? { serverId: server.id, port: 25569 } : { accepted: true });
    useAppStore.setState({ bridge: { ...bridge, request: request as BridgeAdapter['request'] } });
    render(<NavigationGuardProvider><ServerWorkspace serverId={server.id} /></NavigationGuardProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'Review server port' }));
    const field = screen.getByRole('spinbutton', { name: 'Server port' }) as HTMLInputElement;
    fireEvent.click(screen.getByRole('button', { name: 'Find a free port' }));
    await waitFor(() => expect(field.value).toBe('25569'));
    expect(request.mock.calls.some(([method]) => method === 'settings.saveServer' || method.startsWith('connectivity.'))).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(field.value).toBe(String(server.port));
    fireEvent.change(field, { target: { value: '65536' } });
    expect((screen.getByRole('button', { name: 'Save changes' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows one evidence-backed issue and routes troubleshooting to its article', () => {
    const server = useAppStore.getState().snapshot!.servers[0];
    const openHelp = vi.fn();
    render(<NavigationGuardProvider><ServerWorkspace serverId={server.id} onOpenHelp={openHelp} /></NavigationGuardProvider>);
    expect(screen.getByText('Port 25565 is already in use')).toBeTruthy();
    expect(screen.getByText(/Evidence: FAILED TO BIND TO PORT/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Troubleshoot' }));
    expect(openHelp).toHaveBeenCalledWith('port-binding-failed');
  });

  it('dismisses one evidence fingerprint and shows a genuinely new occurrence', () => {
    const server = useAppStore.getState().snapshot!.servers[0];
    render(<NavigationGuardProvider><ServerWorkspace serverId={server.id} /></NavigationGuardProvider>);
    fireEvent.click(screen.getByRole('button', { name: /Dismiss Port 25565/ }));
    expect(screen.queryByText('Port 25565 is already in use')).toBeNull();
    const next = structuredClone(useAppStore.getState().snapshot!);
    next.revision += 1;
    next.issues[0].evidenceFingerprint += ':new-process';
    act(() => useAppStore.getState().applySnapshot(next));
    expect(screen.getByText('Port 25565 is already in use')).toBeTruthy();
  });

  it('shows no health banner for a normal stopped server', () => {
    const current = structuredClone(fixtures.stopped);
    current.issues = [];
    useAppStore.setState({ snapshot: current });
    const server = current.servers[0];
    render(<NavigationGuardProvider><ServerWorkspace serverId={server.id} /></NavigationGuardProvider>);
    expect(screen.queryByLabelText(`Current issues for ${server.name}`)).toBeNull();
  });
});
