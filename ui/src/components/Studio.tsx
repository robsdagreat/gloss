import { useMemo, useRef, useState } from 'preact/hooks';
import {
  BAR_COLOR, KIND_HINT, KIND_ORDER, cellText, countByKind, countByStatus, daysBetween, displayReporter, effectiveStatus,
  exportColumns, exportItems, itemRef, kindOf, prLabel, shortDate, statusDef, statusLabel, syncTime,
  type ApiItem, type ApiSnapshot,
} from '../data';
import type { HumanPatch } from '../../../src/api-types';
import { describeRanges, inRanges, parseIssueRanges } from '../../../src/ranges';
import { ArrowIcon, LockIcon, PencilIcon } from './Icons';
import { StatusBadge } from './StatusBadge';

type SortKey = 'number' | 'status' | 'deadline';
type Sort = { key: SortKey; dir: 1 | -1 };

type Props = {
  data: ApiSnapshot;
  syncing: boolean;
  syncLog: string[];
  onSync: () => void;
  onExport: (kind: string) => void;
  onEdit: (key: string, patch: HumanPatch) => void;
  onBulk: (keys: string[], patch: HumanPatch, useForNewIssues: boolean) => Promise<boolean>;
  onOverride: (key: string, override: { status: string; note: string } | null) => void;
  /** The Issues box, shared with the Preview page. */
  rangeText: string;
  onRange: (text: string) => void;
};

export function Studio({ data, syncing, syncLog, onSync, onExport, onEdit, onBulk, onOverride, rangeText, onRange: setRangeText }: Props) {
  const [filter, setFilter] = useState<string>('all'); // 'all' or a status id
  const [query, setQuery] = useState('');
  const [preview, setPreview] = useState(false);
  const [sort, setSort] = useState<Sort>({ key: 'number', dir: -1 });
  const [selected, setSelected] = useState<Set<string>>(new Set());

  // "23-30, 35": the issues today's report is about. Exports from here follow it.
  const range = useMemo(() => (rangeText.trim() ? parseIssueRanges(rangeText, data.sheet.repos) : null), [rangeText, data.sheet.repos]);
  const ranges = range?.ok ? range.ranges : null;
  const scoped = useMemo(() => (ranges ? { ...data, items: data.items.filter((i) => inRanges(i, ranges)) } : data), [data, ranges]);
  const exportQuery = ranges ? `?issues=${encodeURIComponent(rangeText.trim())}` : '';

  const kinds = useMemo(() => countByKind(data), [data]);
  const byStatus = useMemo(() => countByStatus(data), [data]);
  const total = data.items.length;
  const anyDeadline = data.items.some((i) => i.deadline);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = scoped.items.filter((item) => {
      if (filter !== 'all' && effectiveStatus(item) !== filter) return false;
      if (!q) return true;
      return [itemRef(data, item), item.title, item.summary, displayReporter(item)].some((f) => f.toLowerCase().includes(q));
    });
    const rank = (i: ApiItem) => {
      const s = statusDef(data, effectiveStatus(i));
      return KIND_ORDER.indexOf(s.kind) * 1000 + data.statuses.indexOf(s);
    };
    const value = (i: ApiItem): number | string =>
      sort.key === 'number' ? i.number : sort.key === 'status' ? rank(i) : (i.deadline ?? '9999');
    return [...filtered].sort((a, b) => {
      const va = value(a), vb = value(b);
      return (va < vb ? -1 : va > vb ? 1 : a.repo.localeCompare(b.repo) || b.number - a.number) * sort.dir;
    });
  }, [data, scoped, filter, query, sort]);

  // Statuses worth a tile and a chip: every board column, plus Delayed and Won't do when they apply.
  const shown = data.statuses.filter((s) =>
    (byStatus[s.id] ?? 0) > 0 || (s.id === 'delayed' ? anyDeadline : s.id !== 'wont_do'));
  const chips = [{ id: 'all', label: `All ${total}` }, ...shown.filter((s) => byStatus[s.id]).map((s) => ({ id: s.id, label: `${s.label} ${byStatus[s.id]}` }))];
  const changed = syncLog.length === 0 ? null : syncLog[syncLog.length - 1];

  const visibleKeys = rows.map((r) => r.key);
  const selectedRows = [...selected].filter((k) => data.items.some((i) => i.key === k));
  const toggle = (key: string) => setSelected((s) => { const n = new Set(s); n.has(key) ? n.delete(key) : n.add(key); return n; });
  const toggleAll = () => setSelected((s) => {
    const all = visibleKeys.every((k) => s.has(k));
    const n = new Set(s);
    for (const k of visibleKeys) all ? n.delete(k) : n.add(k);
    return n;
  });

  return (
    <main class="frame" id="items">
      <section class="section hero" aria-labelledby="hero-title">
        <div class="hero-text">
          <div class="eyebrow">
            Progress · {data.sheet.name}{data.project && data.sheet.kind === 'repo' ? ` · ${data.project.title}` : ''}
            {data.sheet.repos.length > 1 ? ` · ${data.sheet.repos.length} repositories` : ''}
          </div>
          <h1 class="display" id="hero-title">
            {kinds.done} of {total} requests<br />are done.
          </h1>
          <p class="lede">
            Status is read from GitHub. You write the plain-language columns, then export what
            non-technical people will read.
          </p>
        </div>
        <div class="hero-side">
          <div class="progress" role="img" aria-label={KIND_ORDER.map((k) => `${kinds[k]} ${k}`).join(', ')}>
            {total > 0 && KIND_ORDER.map((k) => kinds[k] > 0 && (
              <div key={k} style={{ width: `${(kinds[k] / total) * 100}%`, background: BAR_COLOR[k] }} />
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
        {shown.map((s) => (
          <div class="tile" key={s.id}>
            <div class="tile-num">{byStatus[s.id] ?? 0}</div>
            <div class="tile-label">{s.label}</div>
            <div class="tile-hint">{s.id === 'delayed' ? 'Past its deadline' : KIND_HINT[s.kind]}</div>
          </div>
        ))}
      </section>

      {data.tips.length > 0 && (
        <section aria-label="What Gloss noticed">
          <div class="group-label">What Gloss noticed · <a href="#/setup">change in Setup</a></div>
          <ul class="tips">{data.tips.map((t) => <li key={t}>{t}</li>)}</ul>
        </section>
      )}

      <div class="section toolbar">
        <div class="toolbar-left" hidden={preview}>
          <label class="sr-only" for="search">Search items</label>
          <input
            id="search" class="search" type="search" placeholder="Search items"
            value={query} onInput={(e) => setQuery(e.currentTarget.value)}
          />
          <div class="range-field">
            <label class="sr-only" for="issue-range">Only these issue numbers</label>
            <input
              id="issue-range" type="text" inputMode="numeric" autoComplete="off" spellcheck={false}
              placeholder={data.sheet.repos.length > 1 ? 'Issues, e.g. api#23-30' : 'Issues, e.g. 23-30'}
              value={rangeText} onInput={(e) => setRangeText(e.currentTarget.value)}
              aria-invalid={range !== null && !range.ok} aria-describedby={range && !range.ok ? 'issue-range-error' : undefined}
              title="Only these issues: 23-30, or 23-30, 35. Exports from Studio follow it."
            />
            {range && !range.ok && <span class="range-error" id="issue-range-error" role="alert">{range.error}</span>}
          </div>
          {chips.map((c) => (
            <button key={c.id} type="button" class="chip" aria-pressed={filter === c.id} onClick={() => setFilter(c.id)}>
              {c.label}
            </button>
          ))}
        </div>
        <div class="legend">
          {!preview && <span><i class="swatch-key swatch-gh" aria-hidden="true" /><LockIcon />From GitHub</span>}
          {!preview && <span><i class="swatch-key swatch-own" aria-hidden="true" /><PencilIcon />You edit</span>}
          <button type="button" class="switch" role="switch" aria-checked={preview} onClick={() => setPreview(!preview)}>
            <span class="switch-track"><span class="switch-thumb" /></span>
            Stakeholder preview
          </button>
        </div>
      </div>

      {!preview && selectedRows.length > 0 && (
        <BulkBar count={selectedRows.length} columns={data.columns} onClear={() => setSelected(new Set())}
          onApply={async (patch, useForNew) => { if (await onBulk(selectedRows, patch, useForNew)) setSelected(new Set()); }} />
      )}

      {preview ? <PreviewTable data={data} rows={exportItems(scoped)} /> : (
        <ItemsTable
          data={data} rows={rows} sort={sort} selected={selected} onToggle={toggle} onToggleAll={toggleAll}
          onSort={(key) => setSort((s) => ({ key, dir: s.key === key ? (s.dir === 1 ? -1 : 1) : key === 'number' ? -1 : 1 }))}
          onEdit={onEdit} onOverride={onOverride}
        />
      )}

      <div class="table-foot">
        <span>{preview
          ? `${scoped.items.length} ${scoped.items.length === 1 ? 'row' : 'rows'} will be exported${ranges ? ` · ${describeRanges(ranges)}` : ''}`
          : `Showing ${rows.length} of ${total}${ranges ? ` · ${describeRanges(ranges)}` : ''}${selectedRows.length ? ` · ${selectedRows.length} selected` : ''}`}</span>
        <span>{preview ? 'Preview: exactly what the export will contain' : 'Tick rows to set a reporter or deadline for many at once'}</span>
      </div>

      <section class="section share" id="export" aria-labelledby="share-title">
        <div class="share-intro">
          <div class="eyebrow">Share</div>
          <h2 class="share-title" id="share-title">Send what people<br />can actually read.</h2>
          {ranges && <p class="lede">These exports cover <strong>{describeRanges(ranges)}</strong>: {scoped.items.length} {scoped.items.length === 1 ? 'row' : 'rows'}. Clear the Issues box to export everything.</p>}
          <p class="why"><a href="#/preview">See how each one looks, and style them</a></p>
        </div>
        <ul class="share-list">
          <ExportRow kind="xlsx" query={exportQuery} name="Spreadsheet (.xlsx)" desc="Open in Excel or Google Sheets, edit, then share." onExport={onExport} />
          <ExportRow kind="csv" query={exportQuery} name="CSV" desc="Plain rows for any tool. Formula characters are escaped." onExport={onExport} />
          <ExportRow kind="html" query={exportQuery} name="HTML report" desc="One file that opens in any browser. No login, no install." onExport={onExport} />
        </ul>
      </section>

      <div class="mono footnote">LOCAL ONLY · TOKEN HELD IN MEMORY · ONLY API.GITHUB.COM IS CONTACTED</div>
    </main>
  );
}

function BulkBar({ count, columns, onApply, onClear }: {
  count: number;
  columns: ApiSnapshot['columns'];
  onApply: (patch: HumanPatch, useForNew: boolean) => void;
  onClear: () => void;
}) {
  const [reporter, setReporter] = useState('');
  const [useForNew, setUseForNew] = useState(false);
  const [deadline, setDeadline] = useState('');
  return (
    <div class="bulk" role="region" aria-label="Edit selected rows">
      <strong>{count} selected</strong>
      <form class="bulk" style={{ padding: 0, position: 'static' }} onSubmit={(e) => { e.preventDefault(); if (reporter.trim()) onApply({ reporter: reporter.trim() }, useForNew); }}>
        <label>{columns.reporter} <input type="text" maxLength={120} placeholder="e.g. Acme Ltd" value={reporter} onInput={(e) => setReporter(e.currentTarget.value)} /></label>
        <label><input type="checkbox" checked={useForNew} onChange={(e) => setUseForNew(e.currentTarget.checked)} /> also for new issues</label>
        <button type="submit" class="btn" disabled={!reporter.trim()}>Set</button>
      </form>
      <form class="bulk" style={{ padding: 0, position: 'static' }} onSubmit={(e) => { e.preventDefault(); if (deadline) onApply({ deadline }, false); }}>
        <label>{columns.deadline} <input type="date" value={deadline} onInput={(e) => setDeadline(e.currentTarget.value)} /></label>
        <button type="submit" class="btn" disabled={!deadline}>Set</button>
        <button type="button" class="link-btn" onClick={() => onApply({ deadline: '' }, false)}>Clear typed deadlines</button>
      </form>
      <span class="spacer" />
      <button type="button" class="link-btn" onClick={onClear}>Clear selection</button>
    </div>
  );
}

type ExportRowProps = { kind: 'xlsx' | 'csv' | 'html'; query: string; name: string; desc: string; onExport: (kind: string) => void };

/** A same-origin download link: the server answers with Content-Disposition: attachment. */
function ExportRow({ kind, query, name, desc, onExport }: ExportRowProps) {
  return (
    <li>
      <a class="export-row" href={`/api/export/${kind}${query}`} download onClick={(e) => { if (import.meta.env.DEV) e.preventDefault(); onExport(kind); }}>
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
  label: string; locked?: boolean; cls?: string; width?: string;
  sortKey?: SortKey; sort: Sort; onSort: (k: SortKey) => void;
};

function Th({ label, locked, cls = '', width, sortKey, sort, onSort }: ThProps) {
  const marker = locked === true ? <LockIcon size={11} /> : locked === false ? <PencilIcon size={11} /> : null;
  const active = sortKey && sort.key === sortKey;
  return (
    <th scope="col" class={cls} style={width ? { width } : undefined} aria-sort={active ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}>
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

/** Stakeholder preview: the export's own columns and cell text (src/report-model.ts). */
function PreviewTable({ data, rows }: { data: ApiSnapshot; rows: ApiItem[] }) {
  const columns = exportColumns(data);
  const edge = (i: number) => (i === 0 ? 'first' : i === columns.length - 1 ? 'last' : '');
  const cls = (key: string, i: number) => `${edge(i)} c-${key}`.trim();
  return (
    <div class="table-wrap">
      <table class="t t-preview">
        <caption class="sr-only">Export preview</caption>
        <thead>
          <tr>{columns.map((c, i) => <th key={c.key} scope="col" class={cls(c.key, i)}>{c.header}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((item) => (
            <tr key={item.key}>
              {columns.map((c, i) => c.key === 'status'
                ? <td key={c.key} class={cls(c.key, i)}><StatusBadge kind={kindOf(data, item)} label={statusLabel(data, item)} /></td>
                : <td key={c.key} class={cls(c.key, i)}>{cellText(data, item, c.key)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length === 0 && <div class="empty">No items match this filter.</div>}
    </div>
  );
}

type TableProps = {
  data: ApiSnapshot; rows: ApiItem[]; sort: Sort; onSort: (k: SortKey) => void;
  selected: Set<string>; onToggle: (key: string) => void; onToggleAll: () => void;
  onEdit: Props['onEdit']; onOverride: Props['onOverride'];
};

function ItemsTable({ data, rows, sort, onSort, selected, onToggle, onToggleAll, onEdit, onOverride }: TableProps) {
  const th = { sort, onSort };
  const cols = data.columns;
  const all = rows.length > 0 && rows.every((r) => selected.has(r.key));
  const some = !all && rows.some((r) => selected.has(r.key));
  return (
    <div class="table-wrap">
      <table class="t">
        <caption class="sr-only">Tracked issues</caption>
        <thead>
          <tr>
            <th scope="col" class="first sel">
              <input
                type="checkbox" aria-label={all ? 'Unselect the rows shown' : 'Select the rows shown'}
                checked={all} ref={(el) => { if (el) el.indeterminate = some; }} onChange={onToggleAll}
              />
            </th>
            <Th {...th} label="#" cls="c-ref" width="7%" locked sortKey="number" />
            <Th {...th} label="Title" cls="c-title" width="19%" locked />
            <Th {...th} label={cols.summary} cls="own c-summary" width="20%" locked={false} />
            <Th {...th} label={cols.reporter} cls="own c-reporter" width="10%" locked={false} />
            <Th {...th} label={cols.status} cls="c-status" width="13%" locked sortKey="status" />
            <Th {...th} label="Pull request" cls="c-pr" width="8%" locked />
            <Th {...th} label={cols.deadline} cls="c-deadline" width="10%" sortKey="deadline" />
            <Th {...th} label={cols.notes} cls="own last c-notes" width="13%" locked={false} />
          </tr>
        </thead>
        <tbody>
          {rows.map((item) => {
            const late = kindOf(data, item) === 'attention' && item.deadline && item.deadline < data.today && !item.override
              ? daysBetween(item.deadline, data.today) : 0;
            const ref = itemRef(data, item);
            return (
              <tr key={item.key} class={selected.has(item.key) ? 'selected' : undefined}>
                <td class="first sel">
                  <input type="checkbox" aria-label={`Select ${ref}`} checked={selected.has(item.key)} onChange={() => onToggle(item.key)} />
                </td>
                <td class="mono ref c-ref">{ref}</td>
                <td class="c-title"><a class="issue-link" href={item.url} target="_blank" rel="noopener noreferrer">{item.title}</a></td>
                <td class="own c-summary">
                  <EditableCell
                    label={`Summary for ${ref}`} value={item.summary} placeholder={item.displayTitle} maxLength={500}
                    onSave={(summary) => onEdit(item.key, { summary })}
                  />
                </td>
                <td class="own c-reporter">
                  <EditableCell
                    label={`Reporter for ${ref}`} value={item.reporter}
                    placeholder={item.reporterFromGitHub ?? 'Add'} maxLength={120}
                    onSave={(reporter) => onEdit(item.key, { reporter })}
                  />
                </td>
                <td class="c-status">
                  <StatusBadge kind={kindOf(data, item)} label={statusLabel(data, item)} />
                  <OverrideControl data={data} item={item} onOverride={onOverride} />
                </td>
                <td class={`mono c-pr${item.prs.length ? '' : ' muted'}`}>{prLabel(item)}</td>
                <td class={`c-deadline${late > 0 ? ' late' : ''}`}>
                  {item.deadlineFromGitHub ? (
                    <>
                      {shortDate(item.deadline!)}
                      <span class="from-gh"><LockIcon size={10} /> from GitHub</span>
                    </>
                  ) : (
                    <input
                      type="date" class="date-input" aria-label={`${cols.deadline} for ${ref}`} value={item.deadline ?? ''}
                      onChange={(e) => { if (e.currentTarget.value !== (item.deadline ?? '')) onEdit(item.key, { deadline: e.currentTarget.value }); }}
                    />
                  )}
                  {late > 0 && <small>{late} {late === 1 ? 'day' : 'days'} late</small>}
                </td>
                <td class="own last c-notes">
                  <EditableCell
                    label={`${cols.notes} for ${ref}`} value={item.notes} placeholder="Add" maxLength={2000}
                    onSave={(notes) => onEdit(item.key, { notes })}
                  />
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

function OverrideControl({ data, item, onOverride }: { data: ApiSnapshot; item: ApiItem; onOverride: Props['onOverride'] }) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState(item.override?.status ?? item.derived);
  const [note, setNote] = useState(item.override?.note ?? '');
  const id = item.key.replace(/[^A-Za-z0-9]/g, '-');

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
    <form class="override-form" onSubmit={(e) => { e.preventDefault(); onOverride(item.key, { status, note }); setOpen(false); }}>
      <label class="sr-only" for={`ov-s-${id}`}>Manual status for {itemRef(data, item)}</label>
      <select id={`ov-s-${id}`} value={status} onChange={(e) => setStatus(e.currentTarget.value)}>
        {data.statuses.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
      </select>
      <label class="sr-only" for={`ov-n-${id}`}>Reason</label>
      <input id={`ov-n-${id}`} type="text" maxLength={200} placeholder="Reason, e.g. waiting on client" value={note} onInput={(e) => setNote(e.currentTarget.value)} />
      <div class="override-actions">
        <button type="submit" class="btn btn-small">Save</button>
        {item.override && (
          <button type="button" class="link-btn" onClick={() => { onOverride(item.key, null); setOpen(false); }}>Use GitHub status</button>
        )}
        <button type="button" class="link-btn" onClick={() => setOpen(false)}>Cancel</button>
      </div>
    </form>
  );
}
