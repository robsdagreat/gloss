import { useState } from 'preact/hooks';
import { KIND_LABEL, KIND_ORDER, type ApiSnapshot, type StatusKind } from '../data';
import type { Choice, DeadlineSource, ReporterSource, SetupPatch, StatusSource } from '../../../src/api-types';

type Props = { data: ApiSnapshot; onSave: (patch: SetupPatch) => Promise<boolean> };

/** What Gloss detected about how this team uses GitHub, each part with its reason and an override. */
export function Setup({ data, onSave }: Props) {
  const { setup } = data;
  return (
    <main class="frame">
      <section class="section hero">
        <div class="hero-text">
          <div class="eyebrow">Setup · {data.sheet.name}</div>
          <h1 class="display">Gloss adapts to<br />how you use GitHub.</h1>
          <p class="lede">
            Each part below was detected from your issues and board. Change anything that is wrong: your choice is kept
            on every sync, and "Use detected" hands it back to Gloss.
          </p>
        </div>
      </section>
      <div class="setup">
        <StatusPart setup={setup} onSave={onSave} />
        <DeadlinePart setup={setup} onSave={onSave} />
        <ReporterPart setup={setup} onSave={onSave} />
        <TitlesPart setup={setup} onSave={onSave} />
        <ColumnsPart setup={setup} onSave={onSave} />
      </div>
    </main>
  );
}

type PartProps = { setup: ApiSnapshot['setup']; onSave: Props['onSave'] };

function Why({ choice }: { choice: Choice<unknown> }) {
  return (
    <>
      {choice.reason && <div class="why">{choice.reason}</div>}
      <span class={`origin${choice.origin === 'user' ? ' origin-user' : ''}`}>{choice.origin === 'user' ? 'your choice' : 'detected'}</span>
    </>
  );
}

function Reset({ choice, onReset }: { choice: Choice<unknown>; onReset: () => void }) {
  return choice.origin === 'user' ? <button type="button" class="link-btn" onClick={onReset}>Use detected</button> : null;
}

function StatusPart({ setup, onSave }: PartProps) {
  const source = setup.status.source;
  const sourceKey = (s: StatusSource) => (s.kind === 'board' ? `board:${s.fieldId}` : 'rules');
  const [edits, setEdits] = useState<Record<string, { label: string; kind: StatusKind }>>({});
  const list = setup.status.list.map((s) => ({ ...s, ...edits[s.id] }));
  const dirty = Object.keys(edits).length > 0;

  return (
    <section class="setup-part" aria-labelledby="setup-status">
      <div>
        <h2 id="setup-status">Statuses</h2>
        <Why choice={source} />
      </div>
      <div class="setup-form">
        <label>
          Status comes from{' '}
          <select
            value={sourceKey(source.value)}
            onChange={(e) => {
              const v = e.currentTarget.value;
              setEdits({});
              void onSave({ statusSource: v === 'rules' ? { kind: 'rules' } : { kind: 'board', fieldId: v.slice(6), fieldName: '' } });
            }}
          >
            <option value="rules">Gloss's rules (issues and pull requests)</option>
            {setup.available.statusFields.map((f) => <option key={f.id} value={`board:${f.id}`}>The board's "{f.name}" field</option>)}
          </select>
        </label>
        <table class="status-table">
          <thead><tr><th>Name stakeholders see</th><th>Means</th><th /></tr></thead>
          <tbody>
            {list.map((s) => (
              <tr key={s.id}>
                <td>
                  <input
                    type="text" maxLength={40} value={s.label} aria-label={`Name for ${s.label}`}
                    onInput={(e) => setEdits((x) => ({ ...x, [s.id]: { label: e.currentTarget.value, kind: s.kind } }))}
                  />
                </td>
                <td>
                  <select
                    value={s.kind} aria-label={`What ${s.label} means`}
                    onChange={(e) => setEdits((x) => ({ ...x, [s.id]: { label: s.label, kind: e.currentTarget.value as StatusKind } }))}
                  >
                    {KIND_ORDER.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
                  </select>
                </td>
                <td class="mono muted" style={{ fontSize: '11px' }}>
                  {s.id === 'delayed' ? 'when a deadline passes' : s.id === 'wont_do' ? 'closed as not planned' : s.optionId ? 'board column' : 'Gloss rule'}
                  {s.origin === 'user' ? ' · edited' : ''}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div class="setup-actions">
          <button
            type="button" class="btn btn-small" disabled={!dirty || list.some((s) => !s.label.trim())}
            onClick={async () => {
              const statuses = list.filter((s) => edits[s.id]).map(({ id, label, kind }) => ({ id, label: label.trim(), kind }));
              if (await onSave({ statuses })) setEdits({});
            }}
          >Save statuses</button>
          {dirty && <button type="button" class="link-btn" onClick={() => setEdits({})}>Undo changes</button>}
          <Reset choice={source} onReset={() => { setEdits({}); void onSave({ statusSource: null }); }} />
        </div>
        <div class="why">"Means" decides the colour, the report group and the counts. A closed issue is always Done (or Won't do), whatever column its card is in.</div>
      </div>
    </section>
  );
}

function DeadlinePart({ setup, onSave }: PartProps) {
  const choice = setup.deadline;
  const options: { key: string; label: string; value: DeadlineSource }[] = [
    ...setup.available.dateFields.map((f) => ({ key: `field:${f.id}`, label: `The Project's "${f.name}" date`, value: { kind: 'field', ...f } as DeadlineSource })),
    { key: 'milestone', label: "The milestone's due date", value: { kind: 'milestone' } },
    ...setup.available.iterationFields.map((f) => ({ key: `iteration:${f.id}`, label: `The last day of the "${f.name}"`, value: { kind: 'iteration', ...f } as DeadlineSource })),
    { key: 'none', label: 'None on GitHub: I type them in Studio', value: { kind: 'none' } },
  ];
  const keyOf = (v: DeadlineSource) => (v.kind === 'field' || v.kind === 'iteration' ? `${v.kind}:${v.id}` : v.kind);
  return (
    <section class="setup-part" aria-labelledby="setup-deadline">
      <div>
        <h2 id="setup-deadline">Deadline</h2>
        <Why choice={choice} />
      </div>
      <div class="setup-form">
        <label>
          Deadlines come from{' '}
          <select value={keyOf(choice.value)} onChange={(e) => void onSave({ deadline: options.find((o) => o.key === e.currentTarget.value)!.value })}>
            {options.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
          </select>
        </label>
        <div class="why">GitHub's date wins when there is one. Rows without one take the deadline you type in Studio, one row or many at once. A deadline that passes makes the row Delayed.</div>
        <div class="setup-actions"><Reset choice={choice} onReset={() => void onSave({ deadline: null })} /></div>
      </div>
    </section>
  );
}

function ReporterPart({ setup, onSave }: PartProps) {
  const choice = setup.reporter;
  const [prefix, setPrefix] = useState(choice.value.kind === 'label' ? choice.value.prefix : 'client:');
  const [newReporter, setNewReporter] = useState(setup.newIssueReporter);
  const save = (value: ReporterSource) => void onSave({ reporter: value });
  return (
    <section class="setup-part" aria-labelledby="setup-reporter">
      <div>
        <h2 id="setup-reporter">Reporter</h2>
        <Why choice={choice} />
      </div>
      <div class="setup-form">
        <label>
          The reporter comes from{' '}
          <select
            value={choice.value.kind}
            onChange={(e) => {
              const k = e.currentTarget.value;
              save(k === 'label' ? { kind: 'label', prefix: prefix.trim() || 'client:' } : { kind: k as 'author' | 'manual' });
            }}
          >
            <option value="manual">I type it in Studio</option>
            <option value="author">The issue author</option>
            <option value="label">A label</option>
          </select>
        </label>
        {choice.value.kind === 'label' && (
          <form class="setup-actions" onSubmit={(e) => { e.preventDefault(); if (prefix.trim()) save({ kind: 'label', prefix: prefix.trim() }); }}>
            <label>Label prefix <input type="text" maxLength={40} value={prefix} onInput={(e) => setPrefix(e.currentTarget.value)} /></label>
            <button type="submit" class="btn btn-small">Save</button>
          </form>
        )}
        <form class="setup-actions" onSubmit={(e) => { e.preventDefault(); void onSave({ newIssueReporter: newReporter.trim() }); }}>
          <label>Reporter for new issues <input type="text" maxLength={120} placeholder="none" value={newReporter} onInput={(e) => setNewReporter(e.currentTarget.value)} /></label>
          <button type="submit" class="btn btn-small" disabled={newReporter.trim() === setup.newIssueReporter}>Save</button>
        </form>
        <div class="why">A typed reporter always wins. To set one for many rows, tick them on the Items page.</div>
        <div class="setup-actions"><Reset choice={choice} onReset={() => void onSave({ reporter: null })} /></div>
      </div>
    </section>
  );
}

function TitlesPart({ setup, onSave }: PartProps) {
  const choice = setup.stripTitlePrefix;
  return (
    <section class="setup-part" aria-labelledby="setup-titles">
      <div>
        <h2 id="setup-titles">Titles</h2>
        <Why choice={choice} />
      </div>
      <div class="setup-form">
        <label class="check">
          <input type="checkbox" checked={choice.value} onChange={(e) => void onSave({ stripTitlePrefix: e.currentTarget.checked })} />
          Leave tags like "[UI]" or "feat:" out of titles stakeholders see
        </label>
        <div class="why">Only used until you write a plain-language summary for the row.</div>
        <div class="setup-actions"><Reset choice={choice} onReset={() => void onSave({ stripTitlePrefix: null })} /></div>
      </div>
    </section>
  );
}

function ColumnsPart({ setup, onSave }: PartProps) {
  const [names, setNames] = useState(setup.columns);
  const keys = ['summary', 'reporter', 'status', 'deadline', 'notes'] as const;
  const dirty = keys.some((k) => names[k] !== setup.columns[k]);
  return (
    <section class="setup-part" aria-labelledby="setup-columns">
      <div>
        <h2 id="setup-columns">Column names</h2>
        <div class="why">The headers in Studio, the stakeholder preview and every export. Some teams say Client, Request or Due date.</div>
      </div>
      <form class="setup-form" onSubmit={(e) => { e.preventDefault(); void onSave({ columns: names }); }}>
        {keys.map((k) => (
          <label key={k}>
            <input type="text" maxLength={40} value={names[k]} aria-label={`Name of the ${k} column`} onInput={(e) => setNames((n) => ({ ...n, [k]: e.currentTarget.value }))} />
          </label>
        ))}
        <div class="setup-actions">
          <button type="submit" class="btn btn-small" disabled={!dirty}>Save names</button>
          {dirty && <button type="button" class="link-btn" onClick={() => setNames(setup.columns)}>Undo changes</button>}
        </div>
      </form>
    </section>
  );
}
