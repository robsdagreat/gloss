import { useMemo, useRef, useState } from 'preact/hooks';
import {
  STATUS_HINT, STATUS_ORDER, EXPORT_COLUMNS, cellText, exportItems, countByStatus, daysBetween, displayReporter, effectiveStatus,
  prLabel, shortDate, syncTime, type ApiItem, type ApiSnapshot, type Status,
} from '../data';
import type { HumanPatch, OverridePatch } from '../../../src/api-types';
import { ArrowIcon, LockIcon, PencilIcon } from './Icons';
import { StatusBadge } from './StatusBadge';

const BAR_COLOR: Record<Status, string> = {
  done: 'var(--bar-done)',
  in_progress: 'var(--bar-prog)',
  delayed: 'var(--bar-late)',
  pending: 'var(--bar-pend)',
  wont_do: 'var(--bar-wont)',
};

type Filter = 'all' | 'delayed' | 'in_progress';
type SortKey = 'number' | 'status' | 'target';

type Props = {
  data: ApiSnapshot;
  syncing: boolean;
  syncLog: string[];
  onSync: () => void;
  onExport: (kind: string) => void;
  onEdit: (n: number, patch: HumanPatch) => void;
  onOverride: (n: number, patch: OverridePatch) => void;
};

export function Studio({ data, syncing, syncLog, onSync, onExport, onEdit, onOverride }: Props) {
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [preview, setPreview] = useState(false);
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'number', dir: -1 });
  const labels = data.statusLabels;

  const counts = useMemo(() => countByStatus(data.items), [data.items]);
  const total = data.items.length;

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = data.items.filter((item) => {
      if (filter !== 'all' && effectiveStatus(item) !== filter) return false;
      if (!q) return true;
      return [`#${item.number}`, item.title, item.summary, displayReporter(item)].some((f) => f.toLowerCase().includes(q));
    });
    const rank = (s: Status) => STATUS_ORDER.indexOf(s);
    const value = (i: ApiItem): number | string =>
      sort.key === 'number' ? i.number : sort.key === 'status' ? rank(effectiveStatus(i)) : (i.target ?? '9999');
    return [...filtered].sort((a, b) => {
      const va = value(a), vb = value(b);
      return (va < vb ? -1 : va > vb ? 1 : b.number - a.number) * sort.dir;
    });
  }, [data.items, filter, query, sort]);

  const chips: { id: Filter; label: string }[] = [
    { id: 'all', label: `All ${total}` },
    ...(data.delayedEnabled || counts.delayed > 0 ? [{ id: 'delayed' as const, label: `${labels.delayed} ${counts.delayed}` }] : []),
    { id: 'in_progress', label: `${labels.in_progress} ${counts.in_progress}` },
  ];
  const changed = syncLog.length === 0 ? null : syncLog[syncLog.length - 1];

  return (
    <main class="frame" id="items">
      <section class="section hero" aria-labelledby="hero-title">
        <div class="hero-text">
          <div class="eyebrow">
            Progress · {data.repo.owner}/{data.repo.name}{data.project ? ` · ${data.project.title}` : ''}
          </div>
          <h1 class="display" id="hero-title">
            {counts.done} of {total} requests<br />are done.
          </h1>
          <p class="lede">
            Status is read from GitHub. You write the plain-language columns, then export what
            non-technical people will read.
          </p>
        </div>
        <div class="hero-side">
          <div class="progress" role="img" aria-label={STATUS_ORDER.map((s) => `${counts[s]} ${labels[s]}`).join(', ')}>
            {total > 0 && STATUS_ORDER.map((s) => counts[s] > 0 && (
              <div key={s} style={{ width: `${(counts[s] / total) * 100}%`, background: BAR_COLOR[s] }} />
            ))}
          </div>
          <div class="sync-row">
            <span class="mono muted" aria-live="polite">
              {syncing ? 'Syncing with GitHub…' : `Last sync ${syncTime(data.lastSync)}${changed ? ` · ${changed.replace(/^\d\d:\d\d /, '')}` : ''}`}
            </span>
            <button type="button" class="btn" onClick={onSync} disabled={syncing}>
              {syncing ? 'Syncing…' : 'Sync now'}
            </button>
          </div>
          {syncLog.length > 0 && (
            <ul class="sync-log" aria-label="Sync log">
              {syncLog.map((line, i) => <li key={i}>{line}</li>)}
            </ul>
          )}
        </div>
      </section>

      <section class="section tiles" aria-label="Counts by status">
        {STATUS_ORDER.map((s) => {
          // Without a date field only manual overrides can be Delayed.
          const off = s === 'delayed' && !data.delayedEnabled;
          return (
            <div class="tile" key={s}>
              <div class="tile-num">{off && counts[s] === 0 ? '–' : counts[s]}</div>
              <div class="tile-label">{labels[s]}</div>
              <div class="tile-hint">{off ? (counts[s] ? 'Set manually; no target date field' : 'Off: no target date field') : STATUS_HINT[s]}</div>
            </div>
          );
        })}
      </section>

      <div class="section toolbar">
        <div class="toolbar-left" hidden={preview}>
          <label class="sr-only" for="search">Search items</label>
          <input
            id="search" class="search" type="search" placeholder="Search items"
            value={query} onInput={(e) => setQuery(e.currentTarget.value)}
          />
          {chips.map((c) => (
            <button key={c.id} type="button" class="chip" aria-pressed={filter === c.id} onClick={() => setFilter(c.id)}>
              {c.label}
            </button>
          ))}
        </div>
        <div class="legend">
          {!preview && <span><LockIcon />From GitHub</span>}
          {!preview && <span><PencilIcon />You edit</span>}
          <button type="button" class="switch" role="switch" aria-checked={preview} onClick={() => setPreview(!preview)}>
            <span class="switch-track"><span class="switch-thumb" /></span>
            Stakeholder preview
          </button>
        </div>
      </div>

      {preview ? <PreviewTable rows={exportItems(data)} labels={labels} /> : (
        <ItemsTable
          rows={rows} today={data.today} labels={labels} sort={sort}
          onSort={(key) => setSort((s) => ({ key, dir: s.key === key ? (s.dir === 1 ? -1 : 1) : key === 'number' ? -1 : 1 }))}
          onEdit={onEdit} onOverride={onOverride}
        />
      )}

      <div class="table-foot">
        <span>{preview ? `${total} ${total === 1 ? 'row' : 'rows'} will be exported` : `Showing ${rows.length} of ${total}`}</span>
        <span>{preview ? 'Preview: exactly what the export will contain' : 'Edits to your columns are saved on this computer only'}</span>
      </div>

      <section class="section share" id="export" aria-labelledby="share-title">
        <div class="share-intro">
          <div class="eyebrow">Share</div>
          <h2 class="share-title" id="share-title">Send what people<br />can actually read.</h2>
        </div>
        <ul class="share-list">
          <ExportRow kind="xlsx" name="Spreadsheet (.xlsx)" desc="Open in Excel or Google Sheets, edit, then share." onExport={onExport} />
          <ExportRow kind="csv" name="CSV" desc="Plain rows for any tool. Formula characters are escaped." onExport={onExport} />
          <ExportRow kind="html" name="HTML report" desc="One file that opens in any browser. No login, no install." onExport={onExport} />
        </ul>
      </section>

      <div class="mono footnote">LOCAL ONLY · TOKEN HELD IN MEMORY · ONLY API.GITHUB.COM IS CONTACTED</div>
    </main>
  );
}

type ExportRowProps = { kind: 'xlsx' | 'csv' | 'html'; name: string; desc: string; onExport: (kind: string) => void };

/** A same-origin download link: the server answers with Content-Disposition: attachment. */
function ExportRow({ kind, name, desc, onExport }: ExportRowProps) {
  return (
    <li>
      <a class="export-row" href={`/api/export/${kind}`} download onClick={(e) => { if (import.meta.env.DEV) e.preventDefault(); onExport(kind); }}>
        <span>
          <span class="export-name">{name}</span>
          <span class="export-desc" style={{ display: 'block' }}>{desc}</span>
        </span>
        <ArrowIcon />
      </a>
    </li>
  );
}

type ThProps = {
  label: string; locked?: boolean; cls?: string; width: string;
  sortKey?: SortKey; sort: { key: SortKey; dir: 1 | -1 }; onSort: (k: SortKey) => void;
};

function Th({ label, locked, cls = '', width, sortKey, sort, onSort }: ThProps) {
  const marker = locked === true ? <LockIcon size={11} /> : locked === false ? <PencilIcon size={11} /> : null;
  const active = sortKey && sort.key === sortKey;
  return (
    <th scope="col" class={cls} style={{ width }} aria-sort={active ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}>
      {sortKey ? (
        <button type="button" class="th-sort" onClick={() => onSort(sortKey)}>
          {marker}{label}<span class="sort-arrow" aria-hidden="true">{active ? (sort.dir === 1 ? '↑' : '↓') : ''}</span>
        </button>
      ) : (
        <span class="th-inner">{marker}{label}</span>
      )}
    </th>
  );
}

type TableProps = {
  rows: ApiItem[]; today: string; labels: Record<Status, string>;
  sort: { key: SortKey; dir: 1 | -1 }; onSort: (k: SortKey) => void;
  onEdit: Props['onEdit']; onOverride: Props['onOverride'];
};

/** Stakeholder preview: the export's own columns and cell text (src/report-model.ts). */
function PreviewTable({ rows, labels }: { rows: ApiItem[]; labels: Record<Status, string> }) {
  return (
    <div class="table-wrap">
      <table class="t t-preview">
        <caption class="sr-only">Export preview</caption>
        <thead>
          <tr>
            {EXPORT_COLUMNS.map((c, i) => (
              <th key={c.key} scope="col" class={i === 0 ? 'first' : i === EXPORT_COLUMNS.length - 1 ? 'last' : ''}>{c.header}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((item) => (
            <tr key={item.number}>
              {EXPORT_COLUMNS.map((c, i) => {
                const cls = i === 0 ? 'first' : i === EXPORT_COLUMNS.length - 1 ? 'last' : '';
                if (c.key === 'status') {
                  const s = effectiveStatus(item);
                  return <td key={c.key} class={cls}><StatusBadge status={s} label={labels[s]} /></td>;
                }
                return <td key={c.key} class={cls}>{cellText(item, c.key, labels)}</td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length === 0 && <div class="empty">No items match this filter.</div>}
    </div>
  );
}

function ItemsTable({ rows, today, labels, sort, onSort, onEdit, onOverride }: TableProps) {
  const th = { sort, onSort };
  return (
    <div class="table-wrap">
      <table class="t">
        <caption class="sr-only">Tracked issues</caption>
        <thead>
          <tr>
            <Th {...th} label="#" cls="first" width="7%" locked sortKey="number" />
            <Th {...th} label="Title" width="20%" locked />
            <Th {...th} label="Plain-language summary" cls="own" width="27%" locked={false} />
            <Th {...th} label="Reporter" cls="own" width="11%" locked={false} />
            <Th {...th} label="Status" width="15%" locked sortKey="status" />
            <Th {...th} label="Pull request" width="10%" locked />
            <Th {...th} label="Target" cls="last" width="10%" locked sortKey="target" />
          </tr>
        </thead>
        <tbody>
          {rows.map((item) => {
            const status = effectiveStatus(item);
            const late = status === 'delayed' && item.target && !item.override ? daysBetween(item.target, today) : 0;
            return (
              <tr key={item.number}>
                <td class="mono first">#{item.number}</td>
                <td><a class="issue-link" href={item.url} target="_blank" rel="noopener noreferrer">{item.title}</a></td>
                <td class="own">
                  <EditableCell
                    label={`Summary for #${item.number}`} value={item.summary} placeholder={item.title} maxLength={500}
                    onSave={(summary) => onEdit(item.number, { summary })}
                  />
                </td>
                <td class="own">
                  <EditableCell
                    label={`Reporter for #${item.number}`} value={item.reporter}
                    placeholder={item.reporterFromGitHub ?? 'Add'} maxLength={120}
                    onSave={(reporter) => onEdit(item.number, { reporter })}
                  />
                </td>
                <td>
                  <StatusBadge status={status} label={labels[status]} />
                  <OverrideControl item={item} labels={labels} onOverride={onOverride} />
                </td>
                <td class={`mono${item.prs.length ? '' : ' muted'}`}>{prLabel(item)}</td>
                <td class={`last${late > 0 ? ' late' : ''}`}>
                  {item.target ? shortDate(item.target) : 'None'}
                  {late > 0 && <small>{late} {late === 1 ? 'day' : 'days'} late</small>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {rows.length === 0 && <div class="empty">No items match this filter.</div>}
    </div>
  );
}

type EditableProps = { label: string; value: string; placeholder: string; maxLength: number; onSave: (v: string) => void };

function EditableCell({ label, value, placeholder, maxLength, onSave }: EditableProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const cancelled = useRef(false);

  if (!editing) {
    return (
      <button type="button" class="cell-edit" aria-label={`Edit ${label.toLowerCase()}`} onClick={() => { setDraft(value); cancelled.current = false; setEditing(true); }}>
        {value ? value : <span class="cell-placeholder">{placeholder}</span>}
      </button>
    );
  }
  const commit = () => {
    if (cancelled.current) return;
    cancelled.current = true;
    setEditing(false);
    if (draft.trim() !== value) onSave(draft.trim());
  };
  return (
    <textarea
      class="cell-input" aria-label={label} rows={2} maxLength={maxLength} value={draft} placeholder={placeholder}
      ref={(el) => el?.focus()}
      onInput={(e) => setDraft(e.currentTarget.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); commit(); }
        if (e.key === 'Escape') { cancelled.current = true; setEditing(false); }
      }}
    />
  );
}

function OverrideControl({ item, labels, onOverride }: { item: ApiItem; labels: Record<Status, string>; onOverride: Props['onOverride'] }) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<Status>(item.override?.status ?? item.derived);
  const [note, setNote] = useState(item.override?.note ?? '');

  if (!open) {
    return item.override ? (
      <button type="button" class="override-note mono link-btn" title="Manual status; clears when GitHub's state changes" onClick={() => setOpen(true)}>
        manual{item.override.note ? ` · ${item.override.note}` : ''}
      </button>
    ) : (
      <button type="button" class="override-set link-btn" onClick={() => { setStatus(item.derived); setNote(''); setOpen(true); }}>
        Set manually
      </button>
    );
  }
  return (
    <form
      class="override-form"
      onSubmit={(e) => { e.preventDefault(); onOverride(item.number, { status, note }); setOpen(false); }}
    >
      <label class="sr-only" for={`ov-s-${item.number}`}>Manual status for #{item.number}</label>
      <select id={`ov-s-${item.number}`} value={status} onChange={(e) => setStatus(e.currentTarget.value as Status)}>
        {STATUS_ORDER.map((s) => <option key={s} value={s}>{labels[s]}</option>)}
      </select>
      <label class="sr-only" for={`ov-n-${item.number}`}>Reason</label>
      <input id={`ov-n-${item.number}`} type="text" maxLength={200} placeholder="Reason, e.g. waiting on client" value={note} onInput={(e) => setNote(e.currentTarget.value)} />
      <div class="override-actions">
        <button type="submit" class="btn btn-small">Save</button>
        {item.override && (
          <button type="button" class="link-btn" onClick={() => { onOverride(item.number, null); setOpen(false); }}>Use GitHub status</button>
        )}
        <button type="button" class="link-btn" onClick={() => setOpen(false)}>Cancel</button>
      </div>
    </form>
  );
}
