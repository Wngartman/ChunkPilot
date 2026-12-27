// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BridgeAdapter } from '../bridge/client';
import type { BridgeMethod } from '../bridge/types';
import { fixtures, refreshFixtureConnections } from '../fixtures/catalog';
import { NavigationGuardProvider } from '../app/NavigationGuard';
import { useAppStore } from '../state/store';
import { ServerWorkspace } from './ServerWorkspace';

const calls: { method: BridgeMethod; params: Record<string, unknown> }[] = [];
const bridge: BridgeAdapter = {
  request: async <T,>(method: BridgeMethod, params: Record<string, unknown> = {}) => {
    calls.push({ method, params });
    return { accepted: true } as T;
  },
  subscribe: () => () => undefined,
  dispose: () => undefined
};

beforeEach(() => {
  calls.length = 0;
  window.history.replaceState({}, '', '/');
  const current = structuredClone(fixtures.running);
  useAppStore.setState({ snapshot: current, bridge, busy: new Set(), error: null });
});
afterEach(cleanup);

function workspace() {
  refreshFixtureConnections(useAppStore.getState().snapshot!);
  const server = useAppStore.getState().snapshot!.servers[0];
  render(<NavigationGuardProvider><ServerWorkspace serverId={server.id} /></NavigationGuardProvider>);
  return server;
}

describe('server connectivity presentation', () => {
  it('opens the Share dialog and copies the authoritative home-network address', async () => {
    const server = workspace();
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    const dialog = screen.getByRole('dialog', { name: `Share ${server.name}` });
    expect(within(dialog).getByText('Share on your LAN')).toBeTruthy();
    expect(within(dialog).getByText(/will not work over the Internet/i)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Copy LAN address' }));
    expect(calls).toContainEqual({ method: 'connectivity.copyAddress', params: { serverId: server.id, kind: 'lan' } });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('offers explicit Local only alongside LAN and Internet without applying bindings automatically', () => {
    window.history.replaceState({}, '', '/?tab=settings&settings=Connectivity');
    const server = workspace();
    expect(screen.getByRole('button', { name: /^LAN People/ }).getAttribute('data-selected')).toBe('true');
    expect(screen.getByRole('button', { name: /^Internet Friends/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Local only/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Configure later/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Internet Friends/ }));
    expect(calls).toContainEqual({ method: 'connectivity.setMode', params: { serverId: server.id, mode: 'PortForwarding' } });
    expect(calls.some(call => call.method === 'connectivity.applyBinding')).toBe(false);
  });

  it('requires an explicit binding review before applying broader access and restarting a running server', () => {
    window.history.replaceState({}, '', '/?tab=settings&settings=Connectivity');
    const snapshot = structuredClone(fixtures.running);
    const server = snapshot.servers[0];
    server.connection = { ...server.connection, requestedAudienceNotApplied: true, canApplyBinding: true };
    useAppStore.setState({ snapshot });
    render(<NavigationGuardProvider><ServerWorkspace serverId={server.id} /></NavigationGuardProvider>);

    fireEvent.click(screen.getByRole('button', { name: 'Apply binding and restart' }));
    expect(screen.getByRole('alertdialog', { name: 'Apply the selected server binding?' })).toBeTruthy();
    expect(screen.getByText(/Existing firewall or router rules may already permit/)).toBeTruthy();
    expect(calls.some(call => call.method === 'connectivity.applyBinding')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Apply and restart server' }));
    expect(calls).toContainEqual({ method: 'connectivity.applyBinding', params: {
      serverId: server.id, mode: 'HomeNetwork', confirmed: true, restartIfRunning: true
    } });
  });

  it('does not offer an actionable binding mutation when the native safety gate is unavailable', () => {
    window.history.replaceState({}, '', '/?tab=settings&settings=Connectivity');
    const snapshot = structuredClone(fixtures.stopped);
    const server = snapshot.servers[0];
    server.connection = { ...server.connection, requestedAudienceNotApplied: true, canApplyBinding: false,
      bindingApplyUnavailableReason: 'The server layout is not eligible for safe binding changes.' };
    useAppStore.setState({ snapshot });
    render(<NavigationGuardProvider><ServerWorkspace serverId={server.id} /></NavigationGuardProvider>);
    expect((screen.getByRole('button', { name: 'Apply server binding' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('The server layout is not eligible for safe binding changes.')).toBeTruthy();
    expect(calls.some(call => call.method === 'connectivity.applyBinding')).toBe(false);
  });

  it('uses a verified public endpoint only when outside-in evidence exists', () => {
    const current = structuredClone(fixtures.running);
    current.connectivity!.mode = 'PortForwarding';
    current.connectivity!.modeTitle = 'Internet hosting';
    current.connectivity!.status = { title: 'Friends can join', detail: 'Outside-in verified.', tone: 'success' };
    current.connectivity!.addresses.publicVerified = '203.0.113.24:25565';
    current.connectivity!.external.checkedAt = 'Today at 4:42 PM';
    current.servers[0].publicAddress = '203.0.113.24:25565';
    current.servers[0].publicReachability = 'confirmed';
    useAppStore.setState({ snapshot: current });
    const server = workspace();
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    const dialog = screen.getByRole('dialog', { name: `Share ${server.name}` });
    expect(within(dialog).getByText('Share with friends')).toBeTruthy();
    expect(within(dialog).getByText('Connection confirmed')).toBeTruthy();
    expect(within(dialog).getByText('203.0.113.24:25565')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Copy friend address' }));
    expect(calls).toContainEqual({ method: 'connectivity.copyAddress', params: { serverId: server.id, kind: 'public' } });
  });

  it('shows and copies an active router-reported address without claiming it is verified', () => {
    const current = structuredClone(fixtures.running);
    current.connectivity!.mode = 'PortForwarding';
    current.connectivity!.modeTitle = 'Internet hosting';
    current.connectivity!.status = { title: 'Internet access not verified', detail: 'Verification is pending.', tone: 'neutral' };
    current.connectivity!.router.enabled = true;
    current.connectivity!.router.phase = 'Active';
    current.connectivity!.firewall.configured = true;
    current.connectivity!.addresses.routerReported = '203.0.113.24:25565';
    current.connectivity!.addresses.publicVerified = null;
    current.connectivity!.external.phase = 'ProbeUnavailable';
    current.connectivity!.external.canCheck = false;
    useAppStore.setState({ snapshot: current });
    const server = workspace();
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    const dialog = screen.getByRole('dialog', { name: `Share ${server.name}` });
    expect(within(dialog).getByText('Share with friends')).toBeTruthy();
    expect(within(dialog).getByText('Internet sharing configured')).toBeTruthy();
    expect(within(dialog).queryByText('Friends can join')).toBeNull();
    expect(within(dialog).getByText(/outside networks can still impose limits/i)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Copy friend address' }));
    expect(calls).toContainEqual({ method: 'connectivity.copyAddress', params: { serverId: server.id, kind: 'router' } });
  });

  it('presents a three-step owned-state flow without automatically running an outside-in probe', async () => {
    const current = structuredClone(fixtures.running);
    current.connectivity!.mode = 'PortForwarding';
    current.connectivity!.modeTitle = 'Internet hosting';
    current.connectivity!.router.enabled = true;
    current.connectivity!.router.phase = 'Active';
    current.connectivity!.firewall.configured = true;
    current.connectivity!.external.phase = 'NotChecked';
    current.connectivity!.external.canCheck = true;
    current.connectivity!.external.busy = false;
    useAppStore.setState({ snapshot: current });
    window.history.replaceState({}, '', '/?tab=settings&settings=Connectivity');
    const server = workspace();
    const progress = screen.getByLabelText('Internet setup progress');
    expect(within(progress).getByText('Allow through Windows')).toBeTruthy();
    expect(within(progress).getByText('Set up router')).toBeTruthy();
    expect(within(progress).getByText('Keep server running')).toBeTruthy();
    expect(within(progress).queryByText('Check connection')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Verify now' })).toBeNull();
    expect(calls).not.toContainEqual({ method: 'connectivity.external.check', params: { serverId: server.id } });
  });

  it('does not let old outside-in evidence replace incomplete owned Windows state', () => {
    const current = structuredClone(fixtures.running);
    current.connectivity!.mode = 'PortForwarding';
    current.connectivity!.addresses.publicVerified = '203.0.113.24:25565';
    current.connectivity!.external.phase = 'Reachable';
    current.connectivity!.firewall.configured = false;
    current.connectivity!.firewall.consentRequired = false;
    useAppStore.setState({ snapshot: current });
    window.history.replaceState({}, '', '/?tab=settings&settings=Connectivity');
    workspace();
    const progress = screen.getByLabelText('Internet setup progress');
    expect(within(progress).getAllByText('Not set up')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Continue Windows setup' })).toBeTruthy();
  });

  it.each(['Undetermined', 'Unavailable', 'NeedsAttention', 'Conflict'])('surfaces %s without starting the server or changing access', phase => {
    window.history.replaceState({}, '', '/?tab=settings&settings=Connectivity');
    const current = structuredClone(fixtures.stopped);
    const network = current.connectivity!;
    network.mode = 'PortForwarding';
    network.firewall.configured = true;
    Object.assign(network.router, { phase, enabled: true, badge: 'Needs attention', title: 'Review router setup' });
    useAppStore.setState({ snapshot: current });
    const server = workspace();
    expect(screen.getByText('Connection options').closest('details')).toBeNull();
    expect(within(screen.getByLabelText('Internet setup progress')).getByText('Needs attention')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry router check' }));
    expect(calls.filter(item => item.method !== 'workspace.load')).toEqual([
      { method: 'connectivity.router.check', params: { serverId: server.id } }
    ]);
  });

  it('never skips an unavailable firewall action to start a stopped server', () => {
    window.history.replaceState({}, '', '/?tab=settings&settings=Connectivity');
    const current = structuredClone(fixtures.stopped);
    current.connectivity!.mode = 'PortForwarding';
    current.connectivity!.firewall.primaryAction = null;
    current.connectivity!.firewall.configured = false;
    current.connectivity!.router.canCheck = false;
    useAppStore.setState({ snapshot: current });
    workspace();
    fireEvent.click(screen.getByRole('button', { name: 'Firewall help' }));
    expect(calls.filter(item => item.method !== 'workspace.load')).toEqual([]);
  });

  it('keeps a previously checked Internet address copyable without calling it current or verified', () => {
    const current = structuredClone(fixtures.running);
    current.connectivity!.mode = 'PortForwarding';
    current.connectivity!.addresses.routerReported = null;
    current.connectivity!.addresses.publicVerified = null;
    current.connectivity!.addresses.lastKnownPublic = '198.51.100.14:25565';
    current.connectivity!.addresses.lastKnownPublicAt = '2026-08-13T16:42:00-06:00';
    current.connectivity!.external.phase = 'Stale';
    useAppStore.setState({ snapshot: current });
    const server = workspace();
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    const dialog = screen.getByRole('dialog', { name: `Share ${server.name}` });
    expect(within(dialog).getByText('Share with friends')).toBeTruthy();
    expect(within(dialog).getByText('Last used')).toBeTruthy();
    expect(within(dialog).queryByText('Friends can join')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Copy friend address' }));
    expect(calls).toContainEqual({ method: 'connectivity.copyAddress', params: { serverId: server.id, kind: 'last' } });
  });
});
