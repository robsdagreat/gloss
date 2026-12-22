// Studio API client. Same-origin only; state changes are JSON POSTs with the
// X-Gloss header the server requires (S4). The session cookie is HttpOnly.
import type {
  ApiDrafts, ApiImportOptions, ApiSnapshot, DraftsAdd, DraftsRemove, DraftsTarget, DraftsUpdate, ItemsPatch, OverridePatch, SetupPatch, SyncEvent,
} from '../../src/api-types';

export const DEV = import.meta.env.DEV; // `npm run dev`: fixture data, no server

async function post<T>(path: `/api/${string}`, body: unknown): Promise<T> {
  const res = await fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', 'x-gloss': '1' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
  return (await res.json()) as T;
}

export async function getSnapshot(): Promise<ApiSnapshot> {
  const res = await fetch('/api/snapshot', { credentials: 'same-origin' });
  if (res.status === 401) throw new Error('This Studio session has ended. Run gloss studio again and open the new link.');
  if (!res.ok) throw new Error(`Could not load data (HTTP ${res.status})`);
  return (await res.json()) as ApiSnapshot;
}

/** Every change answers with the whole new snapshot: bulk edits and Setup changes touch many rows. */
export const saveItems = (body: ItemsPatch) => post<ApiSnapshot>('/api/items', body);
export const saveOverride = (body: OverridePatch) => post<ApiSnapshot>('/api/override', body);
export const saveSetup = (body: SetupPatch) => post<ApiSnapshot>('/api/setup', body);

// Import drafts: kept on this machine; `gloss import --drafts` publishes them.
export async function getDrafts(): Promise<ApiDrafts> {
  const res = await fetch('/api/drafts', { credentials: 'same-origin' });
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
  return (await res.json()) as ApiDrafts;
}
/** Labels, people, milestones and issue types of the target repository (read from GitHub by the server). */
export async function getImportOptions(refresh = false): Promise<ApiImportOptions> {
  const res = await fetch(`/api/drafts/options${refresh ? '?refresh=1' : ''}`, { credentials: 'same-origin' });
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
  return (await res.json()) as ApiImportOptions;
}
export const addDrafts = (body: DraftsAdd) => post<ApiDrafts>('/api/drafts/add', body);
export const updateDraft = (body: DraftsUpdate) => post<ApiDrafts>('/api/drafts/update', body);
export const removeDrafts = (body: DraftsRemove) => post<ApiDrafts>('/api/drafts/remove', body);
export const setDraftTarget = (body: DraftsTarget) => post<ApiDrafts>('/api/drafts/target', body);

/** POST /api/sync streams server-sent events in the response body. */
export async function runSync(onEvent: (e: SyncEvent) => void): Promise<void> {
  const res = await fetch('/api/sync', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', 'x-gloss': '1' },
    body: '{}',
  });
  if (!res.ok || !res.body) {
    const err = ((await res.json().catch(() => ({}))) as { error?: string }).error;
    throw new Error(err ?? `Sync failed (HTTP ${res.status})`);
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let end: number;
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const chunk = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const data = chunk.split('\n').find((l) => l.startsWith('data: '));
      if (data) onEvent(JSON.parse(data.slice(6)) as SyncEvent);
    }
  }
}
