import { useEffect, useRef, useState } from 'preact/hooks';
import { devFixture, type ApiItem, type ApiSnapshot } from './data';
import type { HumanPatch, OverridePatch } from '../../src/api-types';
import { DEV, getSnapshot, runSync, saveHuman, saveOverride } from './api';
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
  const [data, setData] = useState<ApiSnapshot | null>(DEV ? devFixture : null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncLog, setSyncLog] = useState<string[]>([]);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (DEV) return;
    getSnapshot().then(setData, (err: Error) => setLoadError(err.message));
  }, []);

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
    toastTimer.current = window.setTimeout(() => setToast(null), 3200);
  };

  const replaceItem = (next: ApiItem) =>
    setData((d) => d && { ...d, items: d.items.map((i) => (i.number === next.number ? next : i)) });

  // Optimistic edit: show it now, roll back if the server refuses.
  const update = async (n: number, local: (i: ApiItem) => ApiItem, remote: () => Promise<ApiItem>) => {
    const before = data?.items.find((i) => i.number === n);
    if (!before) return;
    replaceItem(local(before));
    if (DEV) return;
    try {
      replaceItem(await remote());
    } catch (err) {
      replaceItem(before);
      showToast(`Not saved: ${(err as Error).message}`);
    }
  };

  const onEdit = (n: number, patch: HumanPatch) => update(n, (i) => ({ ...i, ...patch }), () => saveHuman(n, patch));
  const onOverride = (n: number, patch: OverridePatch) => update(n, (i) => ({ ...i, override: patch }), () => saveOverride(n, patch));

  const sync = async () => {
    if (syncing) return;
    setSyncing(true);
    setSyncLog([]);
    if (DEV) {
      setTimeout(() => { setSyncLog(['dev mode: no server, nothing synced']); setSyncing(false); }, 300);
      return;
    }
    try {
      await runSync((e) => {
        if (e.type === 'log') setSyncLog((log) => [...log, e.line]);
        if (e.type === 'done') setData(e.snapshot);
        if (e.type === 'error') {
          setSyncLog((log) => [...log, `failed · ${e.message}`]);
          showToast(e.message);
        }
      });
    } catch (err) {
      showToast((err as Error).message);
    } finally {
      setSyncing(false);
    }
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
          <span class="mono muted">{location.host} · local only</span>
          <button type="button" class="btn btn-solid" onClick={goToExport}>Export</button>
        </div>
      </header>

      {!data && (
        <main class="frame">
          <section class="section hero">
            <div class="hero-text">
              <div class="eyebrow">Gloss Studio</div>
              <p class="lede" role={loadError ? 'alert' : 'status'}>{loadError ?? 'Loading…'}</p>
            </div>
          </section>
        </main>
      )}

      {data && route === 'items' && (
        <Studio
          data={data} syncing={syncing} syncLog={syncLog} onSync={sync}
          onEdit={onEdit} onOverride={onOverride}
          onExport={(kind) => showToast(DEV ? 'Exports need the server: run gloss studio.' : `Downloading the ${kind.toUpperCase()} export…`)}
        />
      )}
      {data && route === 'report' && <Report data={data} />}
      {data && route === 'settings' && (
        <main class="frame">
          <section class="section hero">
            <div class="hero-text">
              <div class="eyebrow">Settings</div>
              <h1 class="display">Settings come<br />from gloss init.</h1>
              <p class="lede">
                Repo, Project, issue filter, status names and reporter source are set in the terminal and stored
                outside the repository. Run <code class="mono">gloss init</code> again to change them.
              </p>
            </div>
          </section>
        </main>
      )}

      {toast && <div class="toast" role="status">{toast}</div>}
    </>
  );
}
