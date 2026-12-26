import { useState } from 'react';
import { Button, ConfirmDialog, StatusBadge } from '../../design-system/Primitives';
import type { CrashAnalysis, ServerSummary } from '../../bridge/types';
import { useAppStore } from '../../state/store';
import styles from './ServerChecks.module.css';

type LocalResult = { serverId: string; process: string; listener: string; status: string; firewall: string; detail: string };
const mb = (amount: number) => `${Number((amount / 1024).toFixed(2))} GB`;

type Scan = { serverId: string; checks: number; findings: { title: string; detail: string; articleId: string }[] };

export function ServerScan({ server, onHelp, compact = false }: {
  server: ServerSummary; onHelp: (id: string) => void; compact?: boolean
}) {
  const command = useAppStore(state => state.command);
  const ready = useAppStore(state => state.snapshot?.workspace?.serverId === server.id && state.snapshot.workspace.state === 'Ready');
  const busy = useAppStore(state => state.busy.has('diagnostics.scan'));
  const [result, setResult] = useState<Scan | null>(null);
  const [failed, setFailed] = useState(false);
  const scan = async () => {
    setResult(null);
    setFailed(false);
    try {
      const next = await command<Scan>('diagnostics.scan', { serverId: server.id });
      if (next.serverId !== server.id || !next.checks || !Array.isArray(next.findings)) throw new Error();
      setResult(next);
    } catch { setFailed(true); }
  };
  return <section className={styles.scan} aria-label="Server checks">
    <div className={styles.row}>
      <strong>Server checks</strong>
      <Button disabled={!ready || busy} onClick={() => void scan()}>{busy ? 'Checking…' : 'Run diagnostics'}</Button>
      {!compact && <Button variant="subtle" onClick={() => onHelp('first-crash')}>Find a fix</Button>}
    </div>
    {failed && <p role="alert">Scan incomplete. Check that this server folder is accessible and try again.</p>}
    {result && <div role="status">
      <p>{result.findings.length ? 'Review these findings and recent log matches.' :
        'No issue found in the checked paths, disk, launch or recent logs. This does not test internet access.'}</p>
      {result.findings.map((item, index) => <div key={index} className={styles.finding}>
        <div><strong>{item.title}</strong><p>{item.detail}</p></div>
        <Button onClick={() => onHelp(item.articleId)}>Show steps</Button>
      </div>)}
    </div>}
  </section>;
}

export function LocalCheck({ server, onHelp, onNetwork }: {
  server: ServerSummary; onHelp: (id: string) => void; onNetwork: () => void;
}) {
  const command = useAppStore(state => state.command);
  const busy = useAppStore(state => state.busy.has('diagnostics.localConnection'));
  const [result, setResult] = useState<LocalResult | null>(null);
  const [failed, setFailed] = useState(false);
  const check = async () => {
    setResult(null);
    setFailed(false);
    try {
      const response = await command<LocalResult>('diagnostics.localConnection', { serverId: server.id });
      if (response.serverId === server.id && response.status) setResult(response);
      else setFailed(true);
    } catch { setFailed(true); }
  };
  if (server.gameKind !== 'Minecraft' || server.state !== 'Running') return null;
  const checks = result ? [['Process', result.process], ['Listener', result.listener], ['Minecraft', result.status], ['Firewall', result.firewall]] : [];
  const reachable = result && result.status === 'Pass' && result.listener === 'Pass' && result.process === 'Pass';
  return <section className={styles.network} aria-label="Connection diagnostics">
    <div className={styles.row}>
      <Button disabled={busy} onClick={() => void check()}>{busy ? 'Testing…' : 'Test local connection'}</Button>
      <Button variant="subtle" onClick={() => onHelp('connection-timeout')}>Trouble joining?</Button>
    </div>
    {failed && <p role="alert">Check unavailable. Try again once this server is ready.</p>}
    {result && <div role="status">
      <div className={styles.row}>{checks.map(([label, value]) =>
        <StatusBadge key={label} tone={value === 'Pass' ? 'success' : value === 'Error' ? 'danger' : 'neutral'}>
          {label} · {value === 'Pass' ? 'OK' : value}
        </StatusBadge>)}</div>
      <p>{result.detail}</p>
      <p>{reachable ? 'Local status passed. Check the LAN or internet path separately.' : 'Review the listener and server status before changing router settings.'}</p>
      <div className={styles.row}>
        <Button onClick={onNetwork}>Open networking</Button>
        <Button variant="subtle" onClick={() => onHelp(result.firewall === 'Error' ? 'windows-firewall-needs-attention' :
          reachable ? 'network-public' : 'network-status')}>Show next steps</Button>
      </div>
    </div>}
  </section>;
}

export function PortSuggestion({ server, onSuggest, disabled }: {
  server: ServerSummary; onSuggest: (port: number) => void; disabled: boolean;
}) {
  const [message, setMessage] = useState('');
  const command = useAppStore(state => state.command);
  const busy = useAppStore(state => state.busy.has('diagnostics.suggestPort'));
  if (server.gameKind !== 'Minecraft' || !['Stopped', 'Crashed'].includes(server.state)) return null;
  const find = async () => {
    setMessage('');
    try {
      const result = await command<{ serverId: string; port: number | null }>('diagnostics.suggestPort', { serverId: server.id });
      const current = useAppStore.getState().snapshot;
      if (current?.selectedServerId !== server.id || result.serverId !== server.id ||
          current.servers.find(item => item.id === server.id)?.state !== server.state)
        throw new Error();
      if (!result.port || !Number.isInteger(result.port) || result.port < 25565 || result.port > 25596) {
        setMessage('No free port found in 25565–25596. Choose a different port manually.');
        return;
      }
      onSuggest(result.port);
    } catch { setMessage('The port check could not finish. Check the selected server and try again.'); }
  };
  return <>
    <Button disabled={disabled || busy} onClick={() => void find()}>{busy ? 'Checking ports…' : 'Find a free port'}</Button>
    {message && <small role="status">{message}</small>}
  </>;
}

export function HeapRepair({ server, report, onResources }: {
  server: ServerSummary; report: CrashAnalysis; onResources: () => void;
}) {
  const [review, setReview] = useState<CrashAnalysis['memoryOffer']>(null);
  const [saved, setSaved] = useState<number | null>(null);
  const [error, setError] = useState('');
  const busy = useAppStore(state => state.busy.has('diagnostics.applyMemory'));
  const command = useAppStore(state => state.command);
  const offer = report.memoryOffer;
  const valid = offer && report.reportId === offer.reportId && server.state === 'Crashed' &&
    server.maximumMemoryBytes === offer.currentMb * 1048576 && server.managed && server.gameKind === 'Minecraft';
  const apply = async () => {
    setReview(null);
    if (!review || !valid || review.proposedMb !== offer.proposedMb || review.currentMb !== offer.currentMb || busy) {
      setError('The recommendation changed. Review the latest values before applying.');
      return;
    }
    try {
      setError('');
      const result = await command<{ serverId: string; maximumRamMb: number }>('diagnostics.applyMemory', {
        serverId: server.id, reportId: review.reportId, currentMb: review.currentMb, proposedMb: review.proposedMb, confirmed: true
      });
      if (result.serverId !== server.id || result.maximumRamMb !== review.proposedMb) throw new Error('The change could not be confirmed. Check Resources.');
      setSaved(result.maximumRamMb);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'RAM change failed. Check Resources.'); }
  };
  if (report.code !== 'java.memory') return null;
  return <div className={styles.heap}>
    {saved ? <p role="status">Maximum RAM saved at {mb(saved)}. Start the server when ready.</p>
      : valid ? <>
        <strong>Try {mb(offer.proposedMb)} maximum RAM</strong>
        <p>Currently {mb(offer.currentMb)} · {mb(offer.availableMb)} available on this PC. This estimate leaves room for Windows and other workloads.</p>
        <div className={styles.row}>
          <Button variant="primary" disabled={busy} onClick={() => setReview(offer)}>{busy ? 'Saving…' : 'Review RAM change'}</Button>
          <Button onClick={onResources}>Adjust manually</Button>
        </div>
      </> : <><p>No automatic increase is available. Check host memory, launch settings and recent changes.</p>
        <Button onClick={onResources}>Review resources</Button></>}
    {error && <p role="alert">{error}</p>}
    {review && <ConfirmDialog open title="Increase maximum RAM?"
      detail={`Change ${server.name} from ${mb(review.currentMb)} to ${mb(review.proposedMb)} on its next start. Initial RAM stays the same. The server will remain stopped. A memory leak may still recur.`}
      confirmLabel={`Apply ${mb(review.proposedMb)}`} onConfirm={() => void apply()} onCancel={() => setReview(null)} />}
  </div>;
}
