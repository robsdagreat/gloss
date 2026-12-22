import { useEffect, useRef, useState } from 'preact/hooks';
import type { ApiDraft, ApiDrafts, ApiImportOptions, DraftPatch } from '../../../src/api-types';
import { addDrafts, getDrafts, getImportOptions, removeDrafts, setDraftTarget, updateDraft } from '../api';

type Props = { sheetName: string; onToast: (msg: string) => void };

const MAX_TEXT = 200_000;
const CONTACT = { email: 'an email address', phone: 'a phone number' } as const;
const SKIP_WORDS: Record<string, string> = {
  'too short': 'too short', 'chat notice': 'chat notices', 'not a list item': 'text around a list', repeated: 'repeats', 'too many drafts': 'over the draft limit',
};

/**
 * Feedback from reporters and testers becomes issue drafts here. Studio only
 * keeps drafts on this machine: publishing happens in the terminal, with
 * `gloss import --drafts`, after a final preview and a yes.
 */
export function Import({ sheetName, onToast }: Props) {
  const [drafts, setDrafts] = useState<ApiDrafts | null>(null);
  const [options, setOptions] = useState<ApiImportOptions | null>(null);
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadOptions = (refresh = false) => {
    setOptionsError(null);
    getImportOptions(refresh).then(setOptions, (err: Error) => { setOptions(null); setOptionsError(err.message); });
  };

  useEffect(() => {
    const load = () => getDrafts().then(setDrafts, (err: Error) => setLoadError(err.message));
    load();
    loadOptions();
    // `gloss import --drafts` changes the drafts from the terminal: pick that up on return.
    addEventListener('focus', load);
    return () => removeEventListener('focus', load);
  }, []);

  /** Runs a change and takes the server's answer; says what went wrong otherwise. */
  const run = async (change: () => Promise<ApiDrafts>): Promise<ApiDrafts | null> => {
    try {
      const next = await change();
      setDrafts(next);
      return next;
    } catch (err) {
      onToast(`Not saved: ${(err as Error).message}`);
      return null;
    }
  };

  const save = (id: string, patch: DraftPatch) => run(() => updateDraft({ id, patch }));

  if (!drafts) {
    return (
      <main class="frame">
        <section class="section hero"><div class="hero-text">
          <div class="eyebrow">Import</div>
          <p class="lede" role={loadError ? 'alert' : 'status'}>{loadError ?? 'Loading…'}</p>
        </div></section>
      </main>
    );
  }

  const open = drafts.drafts.filter((d) => d.state !== 'published');
  const done = drafts.drafts.filter((d) => d.state === 'published');
  const ready = open.filter((d) => d.state === 'ready');

  return (
    <main class="frame">
      <section class="section hero">
        <div class="hero-text">
          <div class="eyebrow">Import · {sheetName}</div>
          <h1 class="display">Turn feedback<br />into issues.</h1>
          <p class="lede">
            Paste messages from reporters and testers, one at a time or a whole chat at once. Edit the drafts here;
            nothing reaches GitHub until you publish them from your terminal.
          </p>
        </div>
        <div class="import-target">
          <label>
            Issues go to{' '}
            {drafts.repos.length > 1 ? (
              <select value={drafts.repo ?? ''} onChange={(e) => {
                const repo = e.currentTarget.value;
                void run(() => setDraftTarget({ repo })).then((next) => next && loadOptions());
              }}>
                {drafts.repos.map((r) => <option key={r} value={r}>{r}</option>)}
              </select>
            ) : <span class="mono">{drafts.repo ?? 'no repository yet'}</span>}
          </label>
          {drafts.board && drafts.repo && (
            <label class="check">
              <input type="checkbox" checked={drafts.board.on}
                onChange={(e) => void run(() => setDraftTarget({ repo: drafts.repo!, board: e.currentTarget.checked }))} />
              Also put them on the board "{drafts.board.title}"
            </label>
          )}
          {options && !options.isPrivate && <div class="warn-pill">Public repository: anyone can read these issues.</div>}
          {optionsError && <div class="why">{optionsError} Labels, people and milestones need it; drafts still work.</div>}
        </div>
      </section>

      <AddPanel onAdd={async (body) => {
        const next = await run(() => addDrafts(body));
        if (!next) return false;
        const skipped = summarizeSkipped(next.skipped ?? []);
        onToast(`${next.added ? `Added ${next.added} ${next.added === 1 ? 'draft' : 'drafts'}.` : 'No new drafts.'}${skipped ? ` Left out: ${skipped}.` : ''}`);
        return (next.added ?? 0) > 0;
      }} onToast={onToast} />

      <section class="section" aria-labelledby="drafts-h">
        <div class="drafts-head">
          <h2 id="drafts-h">Drafts <span class="muted">{open.length}</span></h2>
          {open.length > 0 && (
            <div class="setup-actions">
              <button type="button" class="link-btn" disabled={open.every((d) => d.state === 'ready')}
                onClick={async () => { for (const d of open.filter((x) => x.state === 'draft')) await save(d.id, { state: 'ready' }); }}>Mark all ready</button>
              <ConfirmButton label="Discard all" confirm={`Discard ${open.length} drafts?`}
                onConfirm={() => void run(() => removeDrafts({ ids: open.map((d) => d.id) }))} />
            </div>
          )}
        </div>
        {open.length === 0 && <p class="empty">No drafts yet. Paste a message above.</p>}
        <ol class="drafts">
          {open.map((d) => (
            <DraftCard key={d.id} draft={d} drafts={open} options={options} onSave={(patch) => save(d.id, patch)}
              onDiscard={() => void run(() => removeDrafts({ ids: [d.id] }))} />
          ))}
        </ol>
      </section>

      {done.length > 0 && (
        <section class="section" aria-labelledby="published-h">
          <div class="drafts-head">
            <h2 id="published-h">Published <span class="muted">{done.length}</span></h2>
            <button type="button" class="link-btn" onClick={() => void run(() => removeDrafts({ ids: done.map((d) => d.id) }))}>Clear this list</button>
          </div>
          <ul class="published">
            {done.map((d) => (
              <li key={d.id}>
                <span class="mono muted">#{d.issue?.number}</span> {d.title}{' '}
                {d.issue && safeLink(d.issue.url) && <a href={d.issue.url} target="_blank" rel="noopener noreferrer">open</a>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {ready.length > 0 && <PublishBar count={ready.length} command={drafts.command} onToast={onToast} />}
    </main>
  );
}

const safeLink = (url: string) => url.startsWith('https://github.com/');

function summarizeSkipped(skipped: { reason: string }[]): string {
  const counts = new Map<string, number>();
  for (const s of skipped) counts.set(s.reason, (counts.get(s.reason) ?? 0) + 1);
  return [...counts].map(([r, n]) => `${n} ${SKIP_WORDS[r] ?? r}`).join(', ');
}

function AddPanel({ onAdd, onToast }: { onAdd: (body: { text: string; single: boolean; reporter?: string }) => Promise<boolean>; onToast: (m: string) => void }) {
  const [one, setOne] = useState('');
  const [oneFrom, setOneFrom] = useState('');
  const [many, setMany] = useState('');
  const [manyFrom, setManyFrom] = useState('');
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const submit = async (text: string, single: boolean, reporter: string, clear: () => void) => {
    if (text.length > MAX_TEXT) { onToast('That is over 200,000 characters. Add it in parts.'); return; }
    setBusy(true);
    if (await onAdd({ text, single, ...(reporter.trim() ? { reporter: reporter.trim() } : {}) })) clear();
    setBusy(false);
  };
  /** The file is read here in the browser and only sent to this Studio. */
  const readFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_TEXT) { onToast(`${file.name} is too big. Split it, or use gloss import <file> in the terminal.`); return; }
    const text = await file.text();
    if (/\u0000/.test(text)) { onToast(`${file.name} is not a text file.`); return; }
    setMany(text);
  };

  return (
    <section class="section import-add" aria-label="Add feedback">
      <form class="import-box" onSubmit={(e) => { e.preventDefault(); void submit(one, true, oneFrom, () => setOne('')); }}>
        <h2>One message</h2>
        <textarea rows={4} maxLength={MAX_TEXT} placeholder="Paste one piece of feedback" value={one} onInput={(e) => setOne(e.currentTarget.value)} />
        <div class="import-row">
          <input type="text" maxLength={120} placeholder="Who sent it (optional)" value={oneFrom} onInput={(e) => setOneFrom(e.currentTarget.value)} />
          <button type="submit" class="btn btn-small" disabled={busy || !one.trim()}>Add draft</button>
        </div>
      </form>
      <form class="import-box" onSubmit={(e) => { e.preventDefault(); void submit(many, false, manyFrom, () => setMany('')); }}>
        <h2>Many at once</h2>
        <textarea
          rows={4} maxLength={MAX_TEXT} class={dragging ? 'dropping' : ''} value={many}
          placeholder="Paste a chat export, a list or several paragraphs, or drop a text file here"
          onInput={(e) => setMany(e.currentTarget.value)}
          onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => { e.preventDefault(); setDragging(false); void readFile(e.dataTransfer?.files[0]); }}
        />
        <div class="import-row">
          <input type="text" maxLength={120} placeholder="Who sent these, if the text doesn't say" value={manyFrom} onInput={(e) => setManyFrom(e.currentTarget.value)} />
          <input ref={fileInput} type="file" accept=".txt,.text,.md,.csv,.log,text/plain" class="sr-only" tabIndex={-1}
            onChange={(e) => { void readFile(e.currentTarget.files?.[0]); e.currentTarget.value = ''; }} />
          <button type="button" class="btn btn-small" onClick={() => fileInput.current?.click()}>Choose a file…</button>
          <button type="submit" class="btn btn-small btn-solid" disabled={busy || !many.trim()}>Split into drafts</button>
        </div>
        <div class="why">One draft per chat message (WhatsApp exports, Slack or Teams copies), list item or paragraph. Short replies like "ok" are left out.</div>
      </form>
    </section>
  );
}

type CardProps = { draft: ApiDraft; drafts: ApiDraft[]; options: ApiImportOptions | null; onSave: (patch: DraftPatch) => Promise<unknown>; onDiscard: () => void };

/** This draft and every draft below it: none of them can be its epic. */
function selfAndBelow(drafts: ApiDraft[], id: string): Set<string> {
  const out = new Set([id]);
  for (let grew = true; grew;) {
    grew = false;
    for (const d of drafts) if (d.parent?.kind === 'draft' && out.has(d.parent.id) && !out.has(d.id)) { out.add(d.id); grew = true; }
  }
  return out;
}

function EpicField({ draft: d, drafts, onSave }: { draft: ApiDraft; drafts: ApiDraft[]; onSave: CardProps['onSave'] }) {
  const p = d.parent;
  const [byNumber, setByNumber] = useState(p?.kind === 'issue');
  const [number, setNumber] = useState(p?.kind === 'issue' ? String(p.number) : '');
  useEffect(() => { setByNumber(p?.kind === 'issue'); setNumber(p?.kind === 'issue' ? String(p.number) : ''); }, [p?.kind, p?.kind === 'issue' ? p.number : 0]);
  const blocked = selfAndBelow(drafts, d.id);
  const choices = drafts.filter((x) => !blocked.has(x.id) && x.state !== 'outside');
  const value = byNumber ? 'issue' : p?.kind === 'draft' ? `draft:${p.id}` : '';
  const saveNumber = () => {
    const n = Number(number.replace(/^#/, '').trim());
    if (!number.trim()) { if (p) void onSave({ parent: null }); return; }
    if (Number.isInteger(n) && n > 0 && !(p?.kind === 'issue' && p.number === n)) void onSave({ parent: { kind: 'issue', number: n } });
  };
  const bad = byNumber && number.trim() !== '' && !/^#?\d{1,7}$/.test(number.trim());
  return (
    <div class="epic-field">
      <label>Goes under
        <select value={value} onChange={(e) => {
          const v = e.currentTarget.value;
          if (v === 'issue') { setByNumber(true); return; }
          setByNumber(false);
          void onSave({ parent: v.startsWith('draft:') ? { kind: 'draft', id: v.slice(6) } : null });
        }}>
          <option value="">No epic</option>
          {choices.length > 0 && (
            <optgroup label="A draft here">
              {choices.map((x) => <option key={x.id} value={`draft:${x.id}`}>{x.title.length > 60 ? `${x.title.slice(0, 57)}…` : x.title}</option>)}
            </optgroup>
          )}
          <option value="issue">An issue on GitHub…</option>
        </select>
      </label>
      {byNumber && (
        <label>Issue number
          <input type="text" inputMode="numeric" placeholder="e.g. 42" value={number} aria-invalid={bad || undefined}
            ref={(el) => { if (el && !p) el.focus(); }}
            onInput={(e) => setNumber(e.currentTarget.value)} onBlur={saveNumber}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); saveNumber(); } }} />
        </label>
      )}
    </div>
  );
}

function DraftCard({ draft: d, drafts, options, onSave, onDiscard }: CardProps) {
  const [title, setTitle] = useState(d.title);
  const [body, setBody] = useState(d.body);
  const [reporter, setReporter] = useState(d.reporter ?? '');
  // Take the server's values when they change (another edit, a reload).
  useEffect(() => { setTitle(d.title); setBody(d.body); setReporter(d.reporter ?? ''); }, [d.title, d.body, d.reporter]);

  const outside = d.state === 'outside';
  const stateLabel = d.state === 'ready' ? 'Ready' : outside ? 'Handled on GitHub' : 'Draft';

  return (
    <li class={`draft draft-${d.state}`}>
      <div class="draft-top">
        <span class={`badge badge-${d.state === 'ready' ? 'done' : outside ? 'waiting' : 'active'}`}>{stateLabel}</span>
        {d.contact.length > 0 && <span class="warn-pill">Has {d.contact.map((c) => CONTACT[c]).join(' and ')}</span>}
        {d.state === 'ready' && d.parent?.kind === 'draft' && drafts.find((x) => x.id === (d.parent as { id: string }).id)?.state !== 'ready'
          && <span class="warn-pill">Its epic is not ready yet</span>}
        {d.children.length > 0 && <span class="epic-pill">Epic · {d.children.length} {d.children.length === 1 ? 'sub-issue' : 'sub-issues'}</span>}
        {d.parent && <span class="why">{d.parent.kind === 'issue' ? `Under #${d.parent.number}` : `Under "${drafts.find((x) => x.id === (d.parent as { id: string }).id)?.title ?? 'a discarded draft'}"`}</span>}
        {d.senderHidden && <span class="why">The chat named the sender by a phone number; it is not published.</span>}
        <span class="spacer" />
        {d.state === 'draft' && <button type="button" class="btn btn-small" onClick={() => void onSave({ state: 'ready' })}>Ready to publish</button>}
        {d.state !== 'draft' && <button type="button" class="link-btn" onClick={() => void onSave({ state: 'draft' })}>Back to draft</button>}
        {d.githubLink && safeLink(d.githubLink) && !outside && (
          <a class="link-btn" href={d.githubLink} target="_blank" rel="noopener noreferrer" title="GitHub's own form, filled in: for templates and anything Gloss doesn't set"
            onClick={() => void onSave({ state: 'outside' })}>Open on GitHub</a>
        )}
        <ConfirmButton label="Discard" confirm="Discard this draft?" onConfirm={onDiscard} />
      </div>

      <div class="draft-grid">
        <div class="draft-words">
          <label class="sr-only" for={`t-${d.id}`}>Title</label>
          <input id={`t-${d.id}`} class="draft-title" type="text" maxLength={256} value={title}
            onInput={(e) => setTitle(e.currentTarget.value)}
            onBlur={() => { if (title.trim() && title !== d.title) void onSave({ title }); else setTitle(d.title); }} />
          <label class="sr-only" for={`b-${d.id}`}>Description</label>
          <textarea id={`b-${d.id}`} rows={Math.min(10, Math.max(3, body.split('\n').length + 1))} maxLength={60_000} value={body}
            onInput={(e) => setBody(e.currentTarget.value)}
            onBlur={() => { if (body !== d.body) void onSave({ body }); }} />
          <details class="draft-preview">
            <summary>What GitHub will get</summary>
            <div class="mono draft-final-title">{d.final.title}</div>
            <pre class="draft-final">{d.final.body}</pre>
          </details>
        </div>

        <div class="draft-fields">
          <label>Reported by
            <input type="text" maxLength={120} value={reporter} placeholder="Nobody named"
              onInput={(e) => setReporter(e.currentTarget.value)}
              onBlur={() => { if (reporter.trim() !== (d.reporter ?? '')) void onSave({ reporter }); }} />
          </label>
          <Picker label="Labels" empty="No labels" chosen={d.labels} disabled={!options}
            choices={(options?.labels ?? []).map((l) => ({ value: l.name, label: l.name, color: l.color }))}
            onChange={(labels) => void onSave({ labels })} max={10} />
          <Picker label="Assignees" empty="Nobody" chosen={d.assignees} disabled={!options}
            choices={(options?.assignees ?? []).map((u) => ({ value: u.login, label: u.name ? `${u.login} · ${u.name}` : u.login }))}
            onChange={(assignees) => void onSave({ assignees })} max={10} />
          <label>Milestone
            <select disabled={!options} value={d.milestone ?? ''} onChange={(e) => {
              const v = e.currentTarget.value;
              void onSave({ milestone: v ? Number(v) : null });
            }}>
              <option value="">None</option>
              {(options?.milestones ?? []).map((m) => <option key={m.number} value={m.number}>{m.title}{m.dueOn ? ` · due ${m.dueOn.slice(0, 10)}` : ''}</option>)}
              {d.milestone !== null && !options?.milestones.some((m) => m.number === d.milestone) && <option value={d.milestone}>Milestone {d.milestone}</option>}
            </select>
          </label>
          {(options?.issueTypes.length ?? 0) > 0 && (
            <label>Type
              <select value={d.issueType ?? ''} onChange={(e) => void onSave({ issueType: e.currentTarget.value || null })}>
                <option value="">None</option>
                {options!.issueTypes.map((t) => <option key={t.name} value={t.name}>{t.name}</option>)}
              </select>
            </label>
          )}
          <EpicField draft={d} drafts={drafts} onSave={onSave} />
          {d.mentions && (
            <label class="check">
              <input type="checkbox" checked={d.keepMentions} onChange={(e) => void onSave({ keepMentions: e.currentTarget.checked })} />
              Notify the @names (otherwise shown as code)
            </label>
          )}
        </div>
      </div>
    </li>
  );
}

type Choice = { value: string; label: string; color?: string };

function Picker({ label, empty, chosen, choices, onChange, disabled, max }: {
  label: string; empty: string; chosen: string[]; choices: Choice[]; onChange: (v: string[]) => void; disabled: boolean; max: number;
}) {
  // Ticks show at once; the server's answer then takes over.
  const [local, setLocal] = useState(chosen);
  useEffect(() => setLocal(chosen), [chosen.join('\u0000')]);
  const pick = (next: string[]) => { setLocal(next); onChange(next); };
  const known = new Set(choices.map((c) => c.value));
  // A chosen value GitHub no longer has stays visible, so it can be removed.
  const all: Choice[] = [...choices, ...local.filter((v) => !known.has(v)).map((v) => ({ value: v, label: `${v} (not found)` }))];
  return (
    <div class="picker-wrap">
      <span>{label}</span>
      <details class="picker">
        <summary aria-disabled={disabled}>{local.length ? local.join(', ') : empty}</summary>
        {!disabled && (
          <div class="picker-list" role="group" aria-label={label}>
            {all.length === 0 && <div class="why">None in this repository.</div>}
            {all.map((c) => (
              <label key={c.value} class="check">
                <input type="checkbox" checked={local.includes(c.value)}
                  disabled={!local.includes(c.value) && local.length >= max}
                  onChange={(e) => pick(e.currentTarget.checked ? [...local, c.value] : local.filter((v) => v !== c.value))} />
                {c.color && /^[0-9a-f]{6}$/i.test(c.color) && <span class="swatch" style={{ background: `#${c.color}` }} aria-hidden="true" />}
                {c.label}
              </label>
            ))}
          </div>
        )}
      </details>
    </div>
  );
}

/** A destructive button that asks on the page itself (no browser dialogs). */
function ConfirmButton({ label, confirm, onConfirm }: { label: string; confirm: string; onConfirm: () => void }) {
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    if (!asking) return;
    const t = setTimeout(() => setAsking(false), 4000);
    return () => clearTimeout(t);
  }, [asking]);
  return asking
    ? <button type="button" class="link-btn danger" onClick={() => { setAsking(false); onConfirm(); }}>{confirm} Yes</button>
    : <button type="button" class="link-btn" onClick={() => setAsking(true)}>{label}</button>;
}

function PublishBar({ count, command, onToast }: { count: number; command: string; onToast: (m: string) => void }) {
  return (
    <div class="publish-bar" role="region" aria-label="Publish">
      <strong>{count} ready.</strong>
      <span>To publish, run in your terminal:</span>
      <code class="mono">{command}</code>
      <button type="button" class="btn btn-small" onClick={() => {
        navigator.clipboard?.writeText(command).then(() => onToast('Copied. Paste it in your terminal.'), () => onToast('Copy it from the bar.'));
      }}>Copy</button>
      <span class="muted">You'll see a final preview there and confirm before anything is created.</span>
    </div>
  );
}
