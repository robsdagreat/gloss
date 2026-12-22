import { useEffect, useRef, useState } from 'preact/hooks';
import { devFixture, type ApiItem, type ApiSnapshot } from './data';
import type { HumanPatch, SetupPatch } from '../../src/api-types';
import { DEV, getSnapshot, runSync, saveItems, saveOverride, saveSetup } from './api';
import { Studio } from './components/Studio';
import { Preview } from './components/Preview';
import { Setup } from './components/Setup';
import { Import } from './components/Import';

type Route = 'items' | 'preview' | 'import' | 'setup';

function readRoute(): Route {
  const r = location.hash.replace(/^#\/?/, '');
  if (r === 'report') return 'preview'; // the old Report page's address
  return r === 'preview' || r === 'setup' || r === 'import' ? r : 'items';
}

const NAV: { id: Route; label: string }[] = [
  { id: 'items', label: 'Items' },
  { id: 'preview', label: 'Preview' },
  { id: 'import', label: 'Import' },
  { id: 'setup', label: 'Setup' },
];

export function App() {
  const [route, setRoute] = useState<Route>(readRoute);
  const [data, setData] = useState<ApiSnapshot | null>(DEV ? devFixture : null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncLog, setSyncLog] = useState<string[]>([]);
  const [toast, setToast] = useState<string | null>(null);
  const [rangeText, setRangeText] = useState(''); // the Issues box, shared by Items and Preview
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
    document.title = route === 'preview' ? 'Gloss preview' : 'Gloss Studio';
  }, [route]);

  const showToast = (msg: string) => {
    setToast(msg);
    clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3200);
  };

  /**
   * Shows a change at once, then takes the server's snapshot (or rolls back if it refuses).
   * Answers whether the change was saved.
   */
  const change = async (local: (d: ApiSnapshot) => ApiSnapshot, remote: () => Promise<ApiSnapshot>): Promise<boolean> => {
    const before = data;
    if (!before) return false;
    setData(local(before));
    if (DEV) return true;
    try {
      setData(await remote());
      return true;
    } catch (err) {
      setData(before);
      showToast(`Not saved: ${(err as Error).message}`);
      return false;
    }
  };

  const patchRows = (keys: string[], patch: HumanPatch) => (d: ApiSnapshot): ApiSnapshot => {
    const set = new Set(keys);
    const edit = (i: ApiItem): ApiItem => {
      const next = { ...i, ...patch, deadline: i.deadline } as ApiItem;
      if (patch.deadline !== undefined && !i.deadlineFromGitHub) next.deadline = patch.deadline || null;
      return next;
    };
    return { ...d, items: d.items.map((i) => (set.has(i.key) ? edit(i) : i)) };
  };

  const onEdit = (key: string, patch: HumanPatch) => void change(patchRows([key], patch), () => saveItems({ keys: [key], patch }));
  const onBulk = async (keys: string[], patch: HumanPatch, useForNewIssues: boolean) => {
    const ok = await change(patchRows(keys, patch), () => saveItems({ keys, patch, useForNewIssues }));
    if (ok) showToast(`Updated ${keys.length} ${keys.length === 1 ? 'row' : 'rows'}${useForNewIssues ? ', and new issues will get the same reporter' : ''}.`);
    return ok;
  };
  const onOverride = (key: string, override: { status: string; note: string } | null) =>
    void change((d) => ({ ...d, items: d.items.map((i) => (i.key === key ? { ...i, override } : i)) }), () => saveOverride({ key, override }));
  const onSetup = async (patch: SetupPatch, saved = 'Saved. Every row now follows the new setup.') => {
    if (DEV) { showToast('Setup changes need the server: run gloss studio.'); return false; }
    const ok = await change((d) => d, () => saveSetup(patch));
    if (ok) showToast(saved);
    return ok;
  };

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
          onEdit={onEdit} onBulk={onBulk} onOverride={onOverride} rangeText={rangeText} onRange={setRangeText}
          onExport={(kind) => showToast(DEV ? 'Exports need the server: run gloss studio.' : `Downloading the ${kind.toUpperCase()} export…`)}
        />
      )}
      {data && route === 'preview' && <Preview data={data} rangeText={rangeText} onRange={setRangeText}
        onSave={(patch) => onSetup(patch, patch.exportStyle === null ? "Back to Gloss's look." : 'Saved. Exports now use this style.')} />}
      {data && route === 'setup' && <Setup data={data} onSave={onSetup} />}
      {data && route === 'import' && (DEV
        ? <main class="frame"><section class="section hero"><div class="hero-text"><div class="eyebrow">Import</div><p class="lede">Import needs the server: run gloss studio.</p></div></section></main>
        : <Import sheetName={data.sheet.name} onToast={showToast} />)}

      {toast && <div class="toast" role="status">{toast}</div>}
    </>
  );
}
