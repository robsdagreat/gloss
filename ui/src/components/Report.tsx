import { displaySummary, effectiveStatus, longDate, reportGroups, reportMeta, reportTiles, reportTitle, countByStatus, type ApiSnapshot } from '../data';
import { StatusBadge } from './StatusBadge';

// The stakeholder report. The HTML export (src/export/html.ts) renders the same
// groups, tiles and lines from src/report-model.ts.
export function Report({ data }: { data: ApiSnapshot }) {
  const done = countByStatus(data.items).done;
  const groups = reportGroups(data);
  const labels = data.statusLabels;

  return (
    <main class="report-page">
      <div class="report-frame">
        <header class="section report-head">
          <div class="eyebrow">Progress report · as of {longDate(data.today)}</div>
          <h1 class="display">{reportTitle(data)}:<br />{done} of {data.items.length} requests done.</h1>
          <p class="lede">
            Every request below came from your feedback. Status updates automatically as fixes are completed.
          </p>
        </header>

        <section class="section tiles report-tiles" aria-label="Counts by status">
          {reportTiles(data).map((t) => (
            <div class="tile" key={t.label}><div class="tile-num">{t.value}</div><div class="tile-label">{t.label}</div></div>
          ))}
        </section>

        {groups.length === 0 && <div class="empty">No requests to show yet.</div>}
        {groups.map((g, gi) => (
          <section aria-label={g.label} key={g.label}>
            <div class="group-label">{g.label}</div>
            <ul class={`group${gi === groups.length - 1 ? ' group-last' : ''}`}>
              {g.items.map((item) => {
                const status = effectiveStatus(item);
                const meta = reportMeta(item);
                return (
                  <li key={item.number}>
                    <div>
                      <div class="item-text">{displaySummary(item)}</div>
                      {meta && <div class="item-meta">{meta}</div>}
                    </div>
                    <StatusBadge status={status} label={labels[status]} />
                  </li>
                );
              })}
            </ul>
          </section>
        ))}

        <footer class="mono report-foot">GENERATED WITH GLOSS · ONE FILE · NO LOGIN NEEDED</footer>
      </div>
    </main>
  );
}
