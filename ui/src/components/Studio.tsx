import { useMemo, useState } from 'preact/hooks';
import {
  STATUS_HINT, STATUS_LABEL, STATUS_ORDER,
  daysBetween, effectiveStatus, prLabel, shortDate,
  type Item, type Snapshot, type Status,
} from '../data';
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

type Props = {
  data: Snapshot;
  syncing: boolean;
  syncLog: string[];
  onSync: () => void;
  onExport: (kind: string) => void;
};

export function Studio({ data, syncing, syncLog, onSync, onExport }: Props) {
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [preview, setPreview] = useState(false);

  const total = STATUS_ORDER.reduce((n, s) => n + data.totals[s], 0);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return data.items.filter((item) => {
      if (filter !== 'all' && effectiveStatus(item) !== filter) return false;
      if (!q) return true;
      return [`#${item.number}`, item.title, item.summary, item.reporter]
        .some((field) => field.toLowerCase().includes(q));
    });
  }, [data.items, filter, query]);

  const chips: { id: Filter; label: string }[] = [
    { id: 'all', label: `All ${total}` },
    { id: 'delayed', label: `Delayed ${data.totals.delayed}` },
    { id: 'in_progress', label: `In progress ${data.totals.in_progress}` },
  ];

  return (
    <main class="frame" id="items">
      <section class="section hero" aria-labelledby="hero-title">
        <div class="hero-text">
          <div class="eyebrow">Progress · {data.repo} · {data.project}</div>
          <h1 class="display" id="hero-title">
            {data.totals.done} of {total} requests<br />are done.
          </h1>
          <p class="lede">
            Status is read from GitHub. You write the plain-language columns, then export what
            non-technical people will read.
          </p>
        </div>
        <div class="hero-side">
          <div class="progress" role="img" aria-label={STATUS_ORDER.map((s) => `${data.totals[s]} ${STATUS_LABEL[s]}`).join(', ')}>
            {STATUS_ORDER.map((s) => (
              <div key={s} style={{ width: `${(data.totals[s] / total) * 100}%`, background: BAR_COLOR[s] }} />
            ))}
          </div>
          <div class="sync-row">
            <span class="mono muted" aria-live="polite">
              {syncing ? 'Syncing with GitHub…' : `Last sync ${data.lastSync} · ${data.rowsChanged} rows changed`}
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
        {STATUS_ORDER.map((s) => (
          <div class="tile" key={s}>
            <div class="tile-num">{data.totals[s]}</div>
            <div class="tile-label">{STATUS_LABEL[s]}</div>
            <div class="tile-hint">{STATUS_HINT[s]}</div>
          </div>
        ))}
      </section>

      <div class="section toolbar">
        <div class="toolbar-left">
          <label class="sr-only" for="search">Search items</label>
          <input
            id="search" class="search" type="search" placeholder="Search items"
            value={query} onInput={(e) => setQuery(e.currentTarget.value)}
          />
          {chips.map((c) => (
            <button
              key={c.id} type="button" class="chip"
              aria-pressed={filter === c.id} onClick={() => setFilter(c.id)}
            >
              {c.label}
            </button>
          ))}
        </div>
        <div class="legend">
          {!preview && <span><LockIcon />From GitHub</span>}
          {!preview && <span><PencilIcon />You edit</span>}
          <button
            type="button" class="switch" role="switch" aria-checked={preview}
            onClick={() => setPreview(!preview)}
          >
            <span class="switch-track"><span class="switch-thumb" /></span>
            Stakeholder preview
          </button>
        </div>
      </div>

      <ItemsTable rows={rows} today={data.today} preview={preview} />

      <div class="table-foot">
        <span>Showing {rows.length} of {total}</span>
        <span>{preview ? 'Preview: exactly what the export will contain' : 'Edits to your columns are saved on this computer only'}</span>
      </div>

      <section class="section share" id="export" aria-labelledby="share-title">
        <div class="share-intro">
          <div class="eyebrow">Share</div>
          <h2 class="share-title" id="share-title">Send what people<br />can actually read.</h2>
        </div>
        <ul class="share-list">
          <ExportRow name="Spreadsheet (.xlsx)" desc="Open in Excel or Google Sheets, edit, then share." onClick={() => onExport('Spreadsheet')} />
          <ExportRow name="CSV" desc="Plain rows for any tool. Formula characters are escaped." onClick={() => onExport('CSV')} />
          <ExportRow name="HTML report" desc="One file that opens in any browser. No login, no install." onClick={() => onExport('HTML report')} />
        </ul>
      </section>

      <div class="mono footnote">LOCAL ONLY · TOKEN HELD IN MEMORY · ONLY API.GITHUB.COM IS CONTACTED</div>
    </main>
  );
}

function ExportRow({ name, desc, onClick }: { name: string; desc: string; onClick: () => void }) {
  return (
    <li>
      <button type="button" class="export-row" onClick={onClick}>
        <span>
          <span class="export-name">{name}</span>
          <span class="export-desc" style={{ display: 'block' }}>{desc}</span>
        </span>
        <ArrowIcon />
      </button>
    </li>
  );
}

function Th({ children, locked, cls = '', width }: { children: string; locked?: boolean; cls?: string; width: string }) {
  return (
    <th scope="col" class={cls} style={{ width }}>
      <span class="th-inner">
        {locked === true && <LockIcon size={11} />}
        {locked === false && <PencilIcon size={11} />}
        {children}
      </span>
    </th>
  );
}

function ItemsTable({ rows, today, preview }: { rows: Item[]; today: string; preview: boolean }) {
  // In stakeholder preview, technical columns (issue number, title, PR) are hidden
  // and lock/edit markers drop away: what is left is what the export contains.
  const marker = (locked: boolean) => (preview ? undefined : locked);
  return (
    <div class="table-wrap">
      <table class="t">
        <caption class="sr-only">Tracked issues</caption>
        <thead>
          <tr>
            {!preview && <Th cls="first" width="7%" locked={marker(true)}>#</Th>}
            {!preview && <Th width="20%" locked={marker(true)}>Title</Th>}
            <Th cls={`own${preview ? ' first' : ''}`} width={preview ? '40%' : '27%'} locked={marker(false)}>Plain-language summary</Th>
            <Th cls="own" width="10%" locked={marker(false)}>Reporter</Th>
            <Th width="14%" locked={marker(true)}>Status</Th>
            {!preview && <Th width="11%" locked={marker(true)}>Pull request</Th>}
            <Th cls="last" width="11%" locked={marker(true)}>Target</Th>
          </tr>
        </thead>
        <tbody>
          {rows.map((item) => {
            const status = effectiveStatus(item);
            const late = status === 'delayed' && item.target && !item.override
              ? daysBetween(item.target, today) : 0;
            return (
              <tr key={item.number}>
                {!preview && <td class="mono first">#{item.number}</td>}
                {!preview && <td>{item.title}</td>}
                <td class={`own${preview ? ' first' : ''}`}>{item.summary}</td>
                <td class="own">{item.reporter}</td>
                <td>
                  <StatusBadge status={status} />
                  {item.override && !preview && (
                    <div class="mono override-note" title="Manual override; clears when GitHub's state changes">
                      manual · {item.override.note}
                    </div>
                  )}
                </td>
                {!preview && <td class={`mono${item.pr ? '' : ' muted'}`}>{prLabel(item)}</td>}
                <td class={`last${late > 0 ? ' late' : ''}`}>
                  {item.target ? shortDate(item.target) : 'None'}
                  {late > 0 && <small>{late} days late</small>}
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
