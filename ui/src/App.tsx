import { useEffect, useRef, useState } from 'preact/hooks';
import { fixture, type Snapshot } from './data';
import { Studio } from './components/Studio';
import { Report } from './components/Report';

type Route = 'items' | 'report' | 'settings';

function readRoute(): Route {
  const r = location.hash.replace(/^#\/?/, '');
  return r === 'report' || r === 'settings' ? r : 'items';
}

const NAV: { id: Route; label: string }[] = [
  { id: 'items', label: 'Items' },
  { id: 'report', label: 'Report' },
  { id: 'settings', label: 'Settings' },
];

export function App() {
  const [route, setRoute] = useState<Route>(readRoute);
  const [data, setData] = useState<Snapshot>(fixture);
  const [syncing, setSyncing] = useState(false);
  const [syncLog, setSyncLog] = useState<string[]>([]);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    const onHash = () => { setRoute(readRoute()); window.scrollTo(0, 0); };
    addEventListener('hashchange', onHash);
    return () => removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    document.title = route === 'report' ? 'Gloss report' : 'Gloss Studio';
  }, [route]);

  const showToast = (msg: string) => {
    setToast(msg);
    clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2600);
  };

  // Mockup only: simulates the server-sent-events log a real sync streams (milestone 3).
  const sync = () => {
    if (syncing) return;
    setSyncing(true);
    const now = new Date();
    const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const lines = [
      `${hhmm} fetching issues from ${data.repo}…`,
      `${hhmm} 31 issues, 18 linked pull requests`,
      `${hhmm} #155 unchanged · #147 unchanged`,
      `${hhmm} done · 0 rows changed`,
    ];
    setSyncLog([]);
    lines.forEach((line, i) => {
      setTimeout(() => {
        setSyncLog((log) => [...log, line]);
        if (i === lines.length - 1) {
          setSyncing(false);
          setData((d) => ({ ...d, lastSync: hhmm, rowsChanged: 0 }));
        }
      }, 350 * (i + 1));
    });
  };

  const goToExport = () => {
    if (route !== 'items') location.hash = '#/items';
    requestAnimationFrame(() => document.getElementById('export')?.scrollIntoView({ behavior: 'smooth' }));
  };

  return (
    <>
      <header class="topbar">
        <a href="#/items" class="brand" style={{ color: 'inherit', textDecoration: 'none' }}>
          <span class="brand-mark" aria-hidden="true" />
          <span class="brand-name">Gloss</span>
          <span class="brand-sub">Studio</span>
        </a>
        <nav class="nav" aria-label="Main">
          {NAV.map((n) => (
            <a key={n.id} href={`#/${n.id}`} aria-current={route === n.id ? 'page' : undefined}>{n.label}</a>
          ))}
        </nav>
        <div class="topbar-right">
          <span class="mono muted">{location.host || '127.0.0.1'} · local only</span>
          <button type="button" class="btn btn-solid" onClick={goToExport}>Export</button>
        </div>
      </header>

      {route === 'items' && (
        <Studio
          data={data} syncing={syncing} syncLog={syncLog} onSync={sync}
          onExport={(kind) => showToast(`${kind} export arrives in milestone 4.`)}
        />
      )}
      {route === 'report' && <Report data={data} title="Booking app" />}
      {route === 'settings' && (
        <main class="frame">
          <section class="section hero">
            <div class="hero-text">
              <div class="eyebrow">Settings</div>
              <h1 class="display">Settings come<br />with gloss init.</h1>
              <p class="lede">Repo, Project, status rules and tracked columns are set in the terminal and stored outside the repository.</p>
            </div>
          </section>
        </main>
      )}

      {toast && <div class="toast" role="status">{toast}</div>}
    </>
  );
}
