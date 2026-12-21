import { countByStatus, displayReporter, displaySummary, effectiveStatus, longDate, shortDate, type ApiItem, type ApiSnapshot } from '../data';
import { StatusBadge } from './StatusBadge';

// The stakeholder report: no technical columns. Milestone 4 renders this
// same layout into the single-file HTML export.

function meta(item: ApiItem): string {
  const reporter = displayReporter(item);
  const parts = reporter ? [`Reported by ${reporter}`] : [];
  const status = effectiveStatus(item);
  if (item.override?.note) parts.push(item.override.note);
  else if (status === 'delayed' && item.target) parts.push(`target was ${shortDate(item.target)}`);
  else if (status === 'in_progress' && item.target) parts.push(`expected ${shortDate(item.target)}`);
  else if (status === 'done' && item.closedAt) parts.push(`fixed ${shortDate(item.closedAt)}`);
  return parts.join(' · ');
}

function Group({ label, items, labels, last }: { label: string; items: ApiItem[]; labels: ApiSnapshot['statusLabels']; last?: boolean }) {
  if (items.length === 0) return null;
  return (
    <section aria-label={label}>
      <div class="group-label">{label}</div>
      <ul class={`group${last ? ' group-last' : ''}`}>
        {items.map((item) => {
          const status = effectiveStatus(item);
          const m = meta(item);
          return (
            <li key={item.number}>
              <div>
                <div class="item-text">{displaySummary(item)}</div>
                {m && <div class="item-meta">{m}</div>}
              </div>
              <StatusBadge status={status} label={labels[status]} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

const RECENT_DONE = 10;

export function Report({ data }: { data: ApiSnapshot }) {
  const t = countByStatus(data.items);
  const total = data.items.length;
  const labels = data.statusLabels;
  const by = (s: string) => data.items.filter((i) => effectiveStatus(i) === s);
  const done = by('done').sort((a, b) => (b.closedAt ?? '').localeCompare(a.closedAt ?? '')).slice(0, RECENT_DONE);
  const title = data.project?.title ?? data.repo.name;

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
          <div class="tile"><div class="tile-num">{t.done}</div><div class="tile-label">{labels.done}</div></div>
          <div class="tile"><div class="tile-num">{t.in_progress}</div><div class="tile-label">{labels.in_progress}</div></div>
          {(data.delayedEnabled || t.delayed > 0) && <div class="tile"><div class="tile-num">{t.delayed}</div><div class="tile-label">{labels.delayed}</div></div>}
          <div class="tile"><div class="tile-num">{t.pending + t.wont_do}</div><div class="tile-label">Not started or closed</div></div>
        </section>

        <Group label="Needs attention" items={by('delayed')} labels={labels} />
        <Group label="In progress" items={by('in_progress')} labels={labels} />
        <Group label="Recently done" items={done} labels={labels} last />

        <footer class="mono report-foot">GENERATED WITH GLOSS · ONE FILE · NO LOGIN NEEDED</footer>
      </div>
    </main>
  );
}
