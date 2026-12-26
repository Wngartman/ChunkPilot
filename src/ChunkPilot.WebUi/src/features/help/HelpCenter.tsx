import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, EmptyState, SearchInput, StatusBadge } from '../../design-system/Primitives';
import { useAppStore } from '../../state/store';
import { helpArticles, helpCategories, type HelpArticle } from './articles';
import { searchHelpArticles } from './search';
import { ServerScan } from './ServerChecks';
import styles from './HelpCenter.module.css';

type Destination = HelpArticle['deepLinks'][number]['destination'];

export function HelpCenter({ initialArticleId, initialError, standalone = false, onDeepLink }: {
  initialArticleId?: string | null; initialError?: string; standalone?: boolean; onDeepLink: (destination: Destination) => void
}) {
  const bridge = useAppStore(state => state.bridge);
  const serverId = useAppStore(state => state.snapshot?.selectedServerId);
  const startId = useMemo(() => initialArticleId || (initialError
    ? searchHelpArticles(helpArticles, initialError)[0]?.id ?? 'first-crash' : ''), [initialArticleId, initialError]);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('All');
  const [selectedId, setSelectedId] = useState(startId);
  const [notice, setNotice] = useState('');
  const articleRef = useRef<HTMLElement>(null);
  const resultsRef = useRef<HTMLElement>(null);
  useEffect(() => {
    setQuery(''); setCategory('All'); setSelectedId(startId); setNotice('');
    if (!startId) return;
    const frame = window.requestAnimationFrame(() => {
      if ((resultsRef.current?.clientHeight ?? 0) <= 175)
        articleRef.current?.scrollIntoView?.({ block: 'start' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [startId]);
  const results = useMemo(() => searchHelpArticles(helpArticles, query).filter(article =>
    category === 'All' || article.category === category), [category, query]);
  const selected = results.find(article => article.id === selectedId) ?? results[0];

  const selectArticle = (id: string, reset = false) => {
    if (reset) { setCategory('All'); setQuery(''); }
    setSelectedId(id);
    setNotice('');
    window.requestAnimationFrame(() => articleRef.current?.scrollIntoView?.({ block: 'start' }));
  };
  const resetList = () => { setSelectedId(''); setNotice(''); if (resultsRef.current) resultsRef.current.scrollTop = 0; };
  const restore = () => {
    Object.keys(window.localStorage).filter(key => key.startsWith('chunkpilot.health.dismissed.')).forEach(key => window.localStorage.removeItem(key));
    setNotice('Dismissed notices restored.');
  };
  const openSource = async (url: string) => {
    try {
      if (!bridge) throw new Error();
      await bridge.request('help.openExternal', { url });
    } catch { setNotice('Could not open that reference. The steps here are available offline.'); }
  };
  return <div className={styles.help} data-standalone={standalone}>
    <header className={styles.search}>
      <h2>Help & troubleshooting</h2>
      <p>Describe the symptom or paste one error line. Search stays on this computer.</p>
      <div className={styles.controls}>
        <SearchInput autoFocus={standalone} value={query} onChange={event => { setQuery(event.target.value); resetList(); }}
          placeholder="Search symptoms or errors" aria-label="Search help and troubleshooting" />
        <select aria-label="Help category" value={category} onChange={event => { setCategory(event.target.value); resetList(); }}>
          <option value="All">All topics</option>
          {helpCategories.map(item => <option key={item}>{item}</option>)}
        </select>
      </div>
      {serverId && <ServerTools key={serverId} onOverview={() => onDeepLink('overview')}
        onArticle={id => selectArticle(id, true)} />}
      <div className={styles.links}>
        {Object.entries({ 'first-crash': 'Crash', 'java-heap-out-of-memory': 'RAM', 'connection-timeout': 'Can’t join',
          'terrain-seams': 'World generation', 'server-lag-or-overload': 'Lag', 'mod-missing-dependency': 'Mods' })
          .map(([id, label]) => <button key={id} onClick={() => selectArticle(id, true)}>{label}</button>)}
      </div>
    </header>
    {!selected ? <section className={styles.empty}>
      <EmptyState title="No matching help article" detail="Try the exception name or a shorter description." />
      <Button onClick={() => { setCategory('All'); setQuery(''); resetList(); }}>Clear filters</Button>
    </section> : <div className={styles.layout}>
      <nav ref={resultsRef} className={styles.results} aria-label="Help results">
        <strong aria-live="polite">{results.length} {results.length === 1 ? 'guide' : 'guides'}</strong>
        {results.map(article => <button key={article.id} aria-current={selected.id === article.id ? 'page' : undefined}
          onClick={() => selectArticle(article.id)}><span>{article.title}</span><small>{article.category}</small></button>)}
      </nav>
      <article className={styles.article} key={selected.id} ref={articleRef}>
        <StatusBadge tone="info">{selected.category}</StatusBadge>
        <h2>{selected.title}</h2>
        <p>{selected.plainLanguage}</p>
        {selected.warnings.map(value => <p className={styles.warning} key={value}>{value}</p>)}
        <h3>What to try</h3>
        <ol>{selected.safeSteps.map(step => <li key={step}>{step}</li>)}</ol>
        {serverId && <div className={styles.links}>{selected.deepLinks.map(link =>
          <Button variant="primary" key={link.destination} onClick={() => onDeepLink(link.destination)}>{link.label}</Button>)}</div>}
        {selected.code && <details><summary>Matching log messages</summary>
          {selected.exactSignatures.map(item => <code key={item}>{item}</code>)}</details>}
        <h3>Related guides</h3>
        <div className={styles.links}>{selected.related.map(id => <button key={id} onClick={() => selectArticle(id, true)}>
          {helpArticles.find(item => item.id === id)?.title}</button>)}</div>
        <footer>{selected.sources.map(source => <Button key={source.url} variant="subtle" onClick={() => void openSource(source.url)}>{source.title}</Button>)}
          <small>Reviewed {selected.lastReviewed}</small></footer>
      </article>
    </div>}
    <div><Button variant="subtle" onClick={restore}>Restore dismissed issue notices</Button>
      {notice && <span role="status">{notice}</span>}</div>
  </div>;
}

// Keep frequent telemetry updates out of the guide list and search input.
function ServerTools({ onOverview, onArticle }: { onOverview: () => void; onArticle: (id: string) => void }) {
  const snapshot = useAppStore(state => state.snapshot);
  const server = snapshot?.servers.find(item => item.id === snapshot.selectedServerId);
  if (!server || !snapshot) return null;
  const issues = snapshot.issues.filter(issue => issue.serverId === server.id);
  const open = <Button variant="subtle" onClick={onOverview}>Open {server.name}</Button>;
  return <>
    {snapshot.workspace?.serverId === server.id && snapshot.workspace.state === 'Ready'
      ? <ServerScan key={`${server.id}:${server.state}:${server.port}`} server={server} onHelp={onArticle} action={open} />
      : <div className={styles.links}>{open}</div>}
    {issues.length > 0 && <div className={styles.links}>
      {issues.map(issue => <Button key={issue.issueId} onClick={() => onArticle(issue.articleId)}>{issue.title}</Button>)}
    </div>}
  </>;
}
