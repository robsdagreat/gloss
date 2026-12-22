// Issue ranges for a report: "23-30", "23-30, 35", or "backend#23-30" on a
// sheet with several repositories. Pure: used by the CLI, the server and the UI.

export type IssueRange = { repo: string | null; from: number; to: number };

const MAX_PARTS = 50;
const MAX_TEXT = 200;
const PART = /^(?:([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)?)#)?#?(\d{1,7})(?:\s*(?:-|–|\.\.)\s*#?(\d{1,7}))?$/;

/**
 * Parses what people type. A part without a repository applies to every
 * repository on the sheet; "name#" or "owner/name#" picks one.
 */
export function parseIssueRanges(text: string, repos: string[]): { ok: true; ranges: IssueRange[] } | { ok: false; error: string } {
  const trimmed = text.trim();
  if (!trimmed) return { ok: false, error: 'Type issue numbers, e.g. 23-30 or 23-30, 35.' };
  if (trimmed.length > MAX_TEXT) return { ok: false, error: 'That is too long. Use fewer ranges.' };
  // "23 - 30" is one range; spaces elsewhere separate parts like commas do.
  const parts = trimmed.replace(/\s*(-|–|\.\.)\s*/g, '$1').split(/[\s,;]+/).filter(Boolean);
  if (parts.length > MAX_PARTS) return { ok: false, error: `At most ${MAX_PARTS} ranges.` };
  const ranges: IssueRange[] = [];
  for (const part of parts) {
    const m = PART.exec(part);
    if (!m) return { ok: false, error: `"${part}" is not an issue number or range, e.g. 23-30.` };
    let repo: string | null = null;
    if (m[1]) {
      const want = m[1].toLowerCase();
      const matches = repos.filter((r) => r.toLowerCase() === want || r.toLowerCase().split('/')[1] === want);
      if (matches.length === 0) return { ok: false, error: `"${m[1]}" is not a repository on this sheet${repos.length ? ` (${repos.map(shortName).join(', ')})` : ''}.` };
      if (matches.length > 1) return { ok: false, error: `"${m[1]}" matches several repositories; write owner/name#.` };
      repo = matches[0]!;
    }
    const from = Number(m[2]);
    const to = m[3] ? Number(m[3]) : from;
    if (from < 1) return { ok: false, error: 'Issue numbers start at 1.' };
    if (to < from) return { ok: false, error: `"${part}" goes backwards; write ${to}-${from}.` };
    ranges.push({ repo, from, to });
  }
  return { ok: true, ranges };
}

export function inRanges(item: { repo: string; number: number }, ranges: IssueRange[]): boolean {
  return ranges.some((r) => (r.repo === null || r.repo.toLowerCase() === item.repo.toLowerCase()) && item.number >= r.from && item.number <= r.to);
}

const shortName = (repo: string) => repo.split('/').pop()!;

/** "Issues 23–30, 35" or "backend 23–30, frontend 4". */
export function describeRanges(ranges: IssueRange[]): string {
  const one = (r: IssueRange) => (r.from === r.to ? `${r.from}` : `${r.from}–${r.to}`);
  const unscoped = ranges.filter((r) => r.repo === null).map(one);
  const byRepo = new Map<string, string[]>();
  for (const r of ranges.filter((x) => x.repo !== null)) byRepo.set(r.repo!, [...(byRepo.get(r.repo!) ?? []), one(r)]);
  return [
    ...(unscoped.length ? [`Issues ${unscoped.join(', ')}`] : []),
    ...[...byRepo].map(([repo, list]) => `${shortName(repo)} ${list.join(', ')}`),
  ].join(' · ');
}

/** For file names: "issues-23-30-35". */
export function rangeSlug(ranges: IssueRange[]): string {
  const slug = ranges
    .map((r) => `${r.repo ? `${shortName(r.repo)}-` : ''}${r.from}${r.to !== r.from ? `-${r.to}` : ''}`)
    .join('_')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-');
  return `issues-${slug}`.slice(0, 60).replace(/[-_]+$/, '');
}
