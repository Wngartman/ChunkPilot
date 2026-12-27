// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NavigationGuardProvider } from '../app/NavigationGuard';
import { fixtures } from '../fixtures/catalog';
import { useAppStore } from '../state/store';
import { ServerWorkspace } from './ServerWorkspace';

const virtual = vi.hoisted(() => ({
  size: 180,
  getTotalSize: vi.fn((): number => virtual.size),
  getVirtualItems: () => [],
  measure: () => undefined,
  measureElement: () => undefined,
  resizeItem: () => undefined,
  scrollToIndex: vi.fn()
}));
vi.mock('@tanstack/react-virtual', () => ({ useVirtualizer: () => virtual }));
let nextFrame = 1;
let frames = new Map<number, FrameRequestCallback>();
function flushFrame() {
  act(() => { const pending = [...frames.values()]; frames.clear(); pending.forEach(callback => callback(0)); });
}
beforeEach(() => {
  nextFrame = 1; frames = new Map(); virtual.size = 180; virtual.scrollToIndex.mockClear();
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { const id = nextFrame++; frames.set(id, callback); return id; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  window.history.replaceState({}, '', '/?tab=console');
  window.localStorage.clear();
  useAppStore.setState({ snapshot: structuredClone(fixtures.running), bridge: null, busy: new Set(), error: null });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('distinguishes an empty console from an empty search and can clear the filter', () => {
  const snapshot = structuredClone(fixtures.running);
  snapshot.console = [];
  useAppStore.setState({ snapshot });
  render(<NavigationGuardProvider><ServerWorkspace serverId={snapshot.servers[0].id} /></NavigationGuardProvider>);
  expect(screen.getByText('No console output yet')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Search console'), { target: { value: 'missing' } });
  expect(screen.getByText('No matching console lines')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
  expect(screen.getByText('No console output yet')).toBeTruthy();
});

it('keeps a rejected command and never clears the next draft when a send finishes', async () => {
  const serverId = useAppStore.getState().snapshot!.servers[0].id;
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  let attempts = 0;
  useAppStore.getState().setBridge({
    request: async <T,>(method: string) => {
      if (method !== 'console.send') return {} as T;
      if (++attempts === 1) throw new Error('Server is stopping');
      await pending;
      return { accepted: true } as T;
    },
    dispose: () => undefined, subscribe: () => () => undefined
  });
  render(<NavigationGuardProvider><ServerWorkspace serverId={serverId} /></NavigationGuardProvider>);
  const entry = screen.getByRole('textbox', { name: 'Server command' }) as HTMLInputElement;
  const send = screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement;
  fireEvent.change(entry, { target: { value: 'list' } });
  await act(async () => { fireEvent.click(send); });
  expect(entry.value).toBe('list');
  expect(useAppStore.getState().error).toBe('Server is stopping');
  fireEvent.click(send);
  expect(send.disabled).toBe(true);
  fireEvent.click(send);
  fireEvent.change(entry, { target: { value: 'save-all' } });
  await act(async () => { finish(); });
  expect(attempts).toBe(2);
  expect(entry.value).toBe('save-all');
  await act(async () => { fireEvent.click(send); });
  expect(entry.value).toBe('');
});

it('follows same-count buffer appends and late measured height, but an upward wheel cancels the queued correction', () => {
  const current = useAppStore.getState().snapshot!;
  render(<NavigationGuardProvider><ServerWorkspace serverId={current.servers[0].id} /></NavigationGuardProvider>);
  flushFrame(); flushFrame(); virtual.scrollToIndex.mockClear();

  const latest = { ...current.console[current.console.length - 1], sequence: 99999, text: 'New end of bounded buffer' };
  act(() => useAppStore.setState({ snapshot: { ...current, console: [...current.console.slice(1), latest] } }));
  flushFrame();
  expect(virtual.scrollToIndex).toHaveBeenLastCalledWith(current.console.length - 1, { align: 'end' });
  flushFrame(); virtual.scrollToIndex.mockClear();

  virtual.size = 460;
  act(() => useAppStore.setState({ snapshot: { ...useAppStore.getState().snapshot!, revision: current.revision + 1 } }));
  flushFrame();
  expect(virtual.scrollToIndex).toHaveBeenCalledOnce();
  flushFrame(); virtual.scrollToIndex.mockClear();

  virtual.size = 620;
  act(() => useAppStore.setState({ snapshot: { ...useAppStore.getState().snapshot!, revision: current.revision + 2 } }));
  fireEvent.wheel(screen.getByRole('region', { name: 'Console output' }), { deltaY: -100 });
  flushFrame();
  expect(virtual.scrollToIndex).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Resume following console' }).getAttribute('aria-pressed')).toBe('false');
});

it('keeps an upward wheel paused through the initial at-bottom scroll event and resumes only after a real return', () => {
  const current = useAppStore.getState().snapshot!;
  render(<NavigationGuardProvider><ServerWorkspace serverId={current.servers[0].id} /></NavigationGuardProvider>);
  flushFrame(); flushFrame(); virtual.scrollToIndex.mockClear();
  const viewport = screen.getByRole('region', { name: 'Console output' });
  Object.defineProperties(viewport, {
    scrollHeight: { configurable: true, value: 600 },
    clientHeight: { configurable: true, value: 100 },
    scrollTop: { configurable: true, writable: true, value: 500 }
  });
  fireEvent.wheel(viewport, { deltaY: -100 });
  fireEvent.scroll(viewport);
  flushFrame();
  expect(virtual.scrollToIndex).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Resume following console' }).getAttribute('aria-pressed')).toBe('false');
  viewport.scrollTop = 360;
  fireEvent.scroll(viewport);
  virtual.size = 700;
  act(() => useAppStore.setState({ snapshot: { ...current, revision: current.revision + 1 } }));
  flushFrame();
  expect(virtual.scrollToIndex).not.toHaveBeenCalled();
  viewport.scrollTop = 500;
  fireEvent.scroll(viewport);
  flushFrame();
  expect(virtual.scrollToIndex).toHaveBeenCalledOnce();
  expect(screen.getByRole('button', { name: 'Pause following console' }).getAttribute('aria-pressed')).toBe('true');
});

it('lets a scrollbar or text-selection pointer cancel queued following without a wheel event', () => {
  const current = useAppStore.getState().snapshot!;
  render(<NavigationGuardProvider><ServerWorkspace serverId={current.servers[0].id} /></NavigationGuardProvider>);
  flushFrame(); flushFrame(); virtual.scrollToIndex.mockClear();
  const viewport = screen.getByRole('region', { name: 'Console output' });
  Object.defineProperties(viewport, {
    scrollHeight: { configurable: true, value: 600 },
    clientHeight: { configurable: true, value: 100 },
    scrollTop: { configurable: true, writable: true, value: 500 }
  });
  virtual.size = 700;
  act(() => useAppStore.setState({ snapshot: { ...current, revision: current.revision + 1 } }));
  // jsdom does not implement PointerEvent; dispatch the equivalent primary-button payload.
  fireEvent(viewport, new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
  fireEvent.scroll(viewport);
  viewport.scrollTop = 360;
  fireEvent.scroll(viewport);
  flushFrame();
  expect(virtual.scrollToIndex).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Resume following console' }).getAttribute('aria-pressed')).toBe('false');
});
