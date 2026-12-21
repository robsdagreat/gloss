import { effectiveStatus, longDate, shortDate, type Item, type Snapshot } from '../data';
import { StatusBadge } from './StatusBadge';

// The stakeholder report: no technical columns. Milestone 4 renders this
// same layout into the single-file HTML export.

function meta(item: Item): string {
  const by = `Reported by ${item.reporter}`;
  const status = effectiveStatus(item);
  if (item.override) return `${by} · ${item.override.note}`;
  if (status === 'delayed' && item.target) return `${by} · target was ${shortDate(item.target)}`;
  if (status === 'in_progress' && item.target) return `${by} · expected ${shortDate(item.target)}`;
  if (status === 'done' && item.closedAt) return `${by} · fixed ${shortDate(item.closedAt)}`;
  return by;
}

function Group({ label, items, last }: { label: string; items: Item[]; last?: boolean }) {
  if (items.length === 0) return null;
  return (
    <section aria-label={label}>
      <div class="group-label">{label}</div>
      <ul class={`group${last ? ' group-last' : ''}`}>
        {items.map((item) => (
          <li key={item.number}>
            <div>
              <div class="item-text">{item.summary}</div>
              <div class="item-meta">{meta(item)}</div>
            </div>
            <StatusBadge status={effectiveStatus(item)} />
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Report({ data, title }: { data: Snapshot; title: string }) {
  const t = data.totals;
  const total = t.done + t.in_progress + t.delayed + t.pending + t.wont_do;
  const by = (s: string) => data.items.filter((i) => effectiveStatus(i) === s);
  const done = by('done').sort((a, b) => (b.closedAt ?? '').localeCompare(a.closedAt ?? ''));

  return (
    <main class="report-page">
      <div class="report-frame">
        <header class="section report-head">
          <div class="eyebrow">Progress report · as of {longDate(data.today)}</div>
          <h1 class="display">{title}:<br />{t.done} of {total} requests done.</h1>
          <p class="lede">
            Every request below came from your feedback. Status updates automatically as fixes are completed.
          </p>
        </header>

        <section class="section tiles report-tiles" aria-label="Counts by status">
          <div class="tile"><div class="tile-num">{t.done}</div><div class="tile-label">Done</div></div>
          <div class="tile"><div class="tile-num">{t.in_progress}</div><div class="tile-label">In progress</div></div>
          <div class="tile"><div class="tile-num">{t.delayed}</div><div class="tile-label">Delayed</div></div>
          <div class="tile"><div class="tile-num">{t.pending + t.wont_do}</div><div class="tile-label">Not started or closed</div></div>
        </section>

        <Group label="Needs attention" items={by('delayed')} />
        <Group label="In progress" items={by('in_progress')} />
        <Group label="Recently done" items={done} last />

        <footer class="mono report-foot">GENERATED WITH GLOSS · ONE FILE · NO LOGIN NEEDED</footer>
      </div>
    </main>
  );
}
