// Read-only GraphQL queries. Field names checked against GitHub's schema
// by introspection (Dec 2026).
import { GitHubError, type GitHubClient } from './client.js';
import type { IssueState, LinkedPR } from '../status.js';
import type { Available, IssueScope } from '../store.js';

export async function verifyRepo(client: GitHubClient, owner: string, name: string) {
  const data = await client.query<{ repository: { id: string; nameWithOwner: string; isPrivate: boolean } | null }>(
    `query Verify($owner: String!, $name: String!) {
      repository(owner: $owner, name: $name) { id nameWithOwner isPrivate }
    }`,
    { owner, name },
  );
  return data.repository;
}

export type ProjectSummary = { id: string; number: number; title: string; closed: boolean; url: string; owner: { login: string } };

const PROJECT_SUMMARY = 'id number title closed url owner { ... on Organization { login } ... on User { login } }';

/** Projects linked to a repository, including organization boards. */
export async function listProjects(client: GitHubClient, owner: string, name: string): Promise<ProjectSummary[]> {
  const data = await client.query<{ repository: { projectsV2: { nodes: ProjectSummary[] } } }>(
    `query Projects($owner: String!, $name: String!) {
      repository(owner: $owner, name: $name) {
        projectsV2(first: 50) { nodes { ${PROJECT_SUMMARY} } }
      }
    }`,
    { owner, name },
  );
  return data.repository.projectsV2.nodes.filter(Boolean);
}

/** A Project by its owner (organization or user) and number, as in its URL. */
export async function getProject(client: GitHubClient, owner: string, number: number): Promise<ProjectSummary | null> {
  const data = await client.query<{ repositoryOwner: { projectV2?: ProjectSummary | null } | null }>(
    `query Project($owner: String!, $number: Int!) {
      repositoryOwner(login: $owner) {
        ... on Organization { projectV2(number: $number) { ${PROJECT_SUMMARY} } }
        ... on User { projectV2(number: $number) { ${PROJECT_SUMMARY} } }
      }
    }`,
    { owner, number },
  );
  return data.repositoryOwner?.projectV2 ?? null;
}

type FieldNode = { id?: string; name?: string; dataType?: string; options?: { id: string; name: string }[] };

/** The Project's date, iteration and single-select fields. */
export async function projectFields(client: GitHubClient, projectId: string): Promise<Available> {
  const data = await client.query<{ node: { fields: { nodes: FieldNode[] } } | null }>(
    `query Fields($id: ID!) {
      node(id: $id) {
        ... on ProjectV2 {
          fields(first: 50) {
            nodes {
              ... on ProjectV2Field { id name dataType }
              ... on ProjectV2IterationField { id name dataType }
              ... on ProjectV2SingleSelectField { id name dataType options { id name } }
            }
          }
        }
      }
    }`,
    { id: projectId },
  );
  const nodes = (data.node?.fields.nodes ?? []).filter((f): f is Required<Pick<FieldNode, 'id' | 'name' | 'dataType'>> & FieldNode => !!f?.id);
  return {
    dateFields: nodes.filter((f) => f.dataType === 'DATE').map(({ id, name }) => ({ id, name })),
    iterationFields: nodes.filter((f) => f.dataType === 'ITERATION').map(({ id, name }) => ({ id, name })),
    statusFields: nodes
      .filter((f) => f.dataType === 'SINGLE_SELECT' && (f.options?.length ?? 0) > 0)
      .map(({ id, name, options }) => ({ id, name, options: options! })),
  };
}

export async function listLabelsAndMilestones(client: GitHubClient, owner: string, name: string) {
  const data = await client.query<{
    repository: {
      labels: { nodes: { name: string }[] };
      milestones: { nodes: { number: number; title: string }[] };
    };
  }>(
    `query Meta($owner: String!, $name: String!) {
      repository(owner: $owner, name: $name) {
        labels(first: 100, orderBy: { field: NAME, direction: ASC }) { nodes { name } }
        milestones(first: 50, states: OPEN, orderBy: { field: DUE_DATE, direction: ASC }) { nodes { number title } }
      }
    }`,
    { owner, name },
  );
  return {
    labels: data.repository.labels.nodes.map((l) => l.name),
    milestones: data.repository.milestones.nodes,
  };
}

/** An item's values on one Project board, by field id. */
export type BoardValues = {
  dates: Record<string, string>;
  iterations: Record<string, { startDate: string; duration: number }>;
  selects: Record<string, string>; // field id → option id
};

/** One issue as read from GitHub, normalized. Which board values matter is decided later, from the config. */
export type RawIssue = Omit<IssueState, 'boardOption'> & {
  id: string;
  repo: string; // "owner/name"
  number: number;
  title: string;
  body: string;
  labels: string[];
  author: string | null;
  assignees: string[];
  createdAt: string;
  closedAt: string | null;
  url: string;
  milestone: { title: string; dueOn: string | null } | null;
  board: BoardValues | null;
};

const ISSUE_FIELDS = `fragment IssueFields on Issue {
  id number title body state stateReason url createdAt closedAt
  repository { nameWithOwner }
  author { login }
  labels(first: 30) { nodes { name } }
  assignees(first: 10) { nodes { login } }
  milestone { title dueOn }
  closedByPullRequestsReferences(first: 10, includeClosedPrs: true) {
    nodes { number state isDraft mergedAt url }
  }
}`;

const FIELD_VALUES = `fieldValues(first: 30) {
  nodes {
    __typename
    ... on ProjectV2ItemFieldDateValue { date field { ... on ProjectV2FieldCommon { id } } }
    ... on ProjectV2ItemFieldIterationValue { startDate duration field { ... on ProjectV2FieldCommon { id } } }
    ... on ProjectV2ItemFieldSingleSelectValue { optionId field { ... on ProjectV2FieldCommon { id } } }
  }
}`;

export const REPO_ISSUES_QUERY = `query Issues(
  $owner: String!, $name: String!, $after: String, $filter: IssueFilters, $withProject: Boolean!
) {
  repository(owner: $owner, name: $name) {
    issues(first: 50, after: $after, filterBy: $filter, orderBy: { field: CREATED_AT, direction: ASC }) {
      pageInfo { hasNextPage endCursor }
      nodes {
        ...IssueFields
        projectItems(first: 20) @include(if: $withProject) {
          nodes { project { id } ${FIELD_VALUES} }
        }
      }
    }
  }
}
${ISSUE_FIELDS}`;

export const PROJECT_ITEMS_QUERY = `query ProjectItems($id: ID!, $after: String) {
  node(id: $id) {
    ... on ProjectV2 {
      items(first: 50, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes {
          isArchived
          ${FIELD_VALUES}
          content { __typename ...IssueFields }
        }
      }
    }
  }
}
${ISSUE_FIELDS}`;

type ValueNode = {
  __typename: string;
  date?: string;
  startDate?: string;
  duration?: number;
  optionId?: string;
  field?: { id?: string } | null;
};

type IssueNode = {
  __typename?: string;
  id: string; number: number; title: string; body: string;
  state: 'OPEN' | 'CLOSED'; stateReason: RawIssue['stateReason'];
  url: string; createdAt: string; closedAt: string | null;
  repository: { nameWithOwner: string };
  author: { login: string } | null;
  labels: { nodes: { name: string }[] };
  assignees: { nodes: { login: string }[] };
  milestone: { title: string; dueOn: string | null } | null;
  closedByPullRequestsReferences: { nodes: LinkedPR[] };
  projectItems?: { nodes: { project: { id: string }; fieldValues: { nodes: ValueNode[] } }[] };
};

export type RepoIssuesPage = {
  repository: { issues: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: IssueNode[] } } | null;
};

export type ProjectItemsPage = {
  node: {
    items: {
      pageInfo: { hasNextPage: boolean; endCursor: string | null };
      nodes: { isArchived: boolean; fieldValues: { nodes: ValueNode[] }; content: IssueNode | { __typename: string } | null }[];
    };
  } | null;
};

export function boardValues(nodes: ValueNode[]): BoardValues {
  const out: BoardValues = { dates: {}, iterations: {}, selects: {} };
  for (const v of nodes) {
    const field = v?.field?.id;
    if (!field) continue;
    if (v.__typename === 'ProjectV2ItemFieldDateValue' && v.date) out.dates[field] = v.date.slice(0, 10);
    if (v.__typename === 'ProjectV2ItemFieldIterationValue' && v.startDate) out.iterations[field] = { startDate: v.startDate, duration: v.duration ?? 0 };
    if (v.__typename === 'ProjectV2ItemFieldSingleSelectValue' && v.optionId) out.selects[field] = v.optionId;
  }
  return out;
}

export function normalizeIssue(node: IssueNode, board: BoardValues | null): RawIssue {
  return {
    id: node.id,
    repo: node.repository.nameWithOwner,
    number: node.number,
    title: node.title,
    body: node.body ?? '',
    state: node.state,
    stateReason: node.stateReason ?? null,
    url: node.url,
    createdAt: node.createdAt,
    closedAt: node.closedAt,
    author: node.author?.login ?? null,
    labels: node.labels.nodes.map((l) => l.name),
    assignees: node.assignees.nodes.map((a) => a.login),
    milestone: node.milestone ? { title: node.milestone.title, dueOn: node.milestone.dueOn?.slice(0, 10) ?? null } : null,
    prs: node.closedByPullRequestsReferences.nodes.filter(Boolean),
    board,
  };
}

const MAX_PAGES = 200; // hard stop at 10,000 items

/** Every issue in one repository, with its values on `projectId` if given. */
export async function fetchRepoIssues(
  client: GitHubClient,
  opts: { owner: string; name: string; scope: IssueScope; projectId: string | null; onPage?: (fetched: number) => void },
): Promise<RawIssue[]> {
  const filter =
    opts.scope.kind === 'label' ? { labels: [opts.scope.label] }
    : opts.scope.kind === 'milestone' ? { milestoneNumber: String(opts.scope.number) }
    : null;
  const out: RawIssue[] = [];
  let after: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const data: RepoIssuesPage = await client.query<RepoIssuesPage>(REPO_ISSUES_QUERY, {
      owner: opts.owner, name: opts.name, after, filter, withProject: opts.projectId !== null,
    });
    if (!data.repository) throw new Error(`Repository ${opts.owner}/${opts.name} is not visible to this token.`);
    const { nodes, pageInfo } = data.repository.issues;
    for (const node of nodes) {
      if (!node) continue;
      const item = opts.projectId ? node.projectItems?.nodes.find((n) => n?.project?.id === opts.projectId) : undefined;
      out.push(normalizeIssue(node, item ? boardValues(item.fieldValues.nodes) : null));
    }
    opts.onPage?.(out.length);
    if (!pageInfo.hasNextPage) break;
    after = pageInfo.endCursor;
  }
  return out;
}

export type ProjectRead = { issues: RawIssue[]; skipped: { pullRequests: number; drafts: number; hidden: number } };

/** Every issue on a Project board, from any repository. Pull requests and draft items are counted, not kept. */
export async function fetchProjectIssues(
  client: GitHubClient,
  opts: { projectId: string; onPage?: (fetched: number) => void },
): Promise<ProjectRead> {
  const issues: RawIssue[] = [];
  const skipped = { pullRequests: 0, drafts: 0, hidden: 0 };
  let after: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const data: ProjectItemsPage = await client.query<ProjectItemsPage>(PROJECT_ITEMS_QUERY, { id: opts.projectId, after });
    if (!data.node) throw new Error('The Project is not visible to this token.');
    const { nodes, pageInfo } = data.node.items;
    for (const node of nodes) {
      if (!node || node.isArchived) continue;
      const content = node.content;
      if (!content) skipped.hidden++; // an issue in a repository this token cannot read
      else if (content.__typename === 'Issue') issues.push(normalizeIssue(content as IssueNode, boardValues(node.fieldValues.nodes)));
      else if (content.__typename === 'PullRequest') skipped.pullRequests++;
      else skipped.drafts++;
    }
    opts.onPage?.(issues.length);
    if (!pageInfo.hasNextPage) break;
    after = pageInfo.endCursor;
  }
  return { issues, skipped };
}

export type ImportTarget = {
  id: string;
  nameWithOwner: string;
  isPrivate: boolean;
  labels: { id: string; name: string; color: string }[];
  assignees: { id: string; login: string; name: string | null }[];
  milestones: { id: string; number: number; title: string; dueOn: string | null }[];
  /** Organization issue types (Bug, Feature, Epic…); empty when the owner has none. */
  issueTypes: { id: string; name: string }[];
  /** Import markers found in the 100 most recent issues: marker → the issue that has it. */
  imported: Map<string, { number: number; url: string }>;
};

export const IMPORT_MARKER = /<!-- gloss-import:([0-9a-f]{12}) -->/g;

/** What `gloss import` needs to know before creating anything. Read with the read token. */
export async function readImportTarget(client: GitHubClient, owner: string, name: string): Promise<ImportTarget | null> {
  const data = await client.query<{
    repository: {
      id: string; nameWithOwner: string; isPrivate: boolean;
      labels: { nodes: ImportTarget['labels'] };
      assignableUsers: { nodes: ImportTarget['assignees'] };
      milestones: { nodes: ImportTarget['milestones'] };
      issueTypes: { nodes: ImportTarget['issueTypes'] } | null;
      issues: { nodes: { number: number; url: string; body: string }[] };
    } | null;
  }>(
    `query ImportTarget($owner: String!, $name: String!) {
      repository(owner: $owner, name: $name) {
        id nameWithOwner isPrivate
        labels(first: 100, orderBy: { field: NAME, direction: ASC }) { nodes { id name color } }
        assignableUsers(first: 100) { nodes { id login name } }
        milestones(first: 50, states: OPEN, orderBy: { field: DUE_DATE, direction: ASC }) { nodes { id number title dueOn } }
        issueTypes(first: 25) { nodes { id name } }
        issues(first: 100, orderBy: { field: CREATED_AT, direction: DESC }) { nodes { number url body } }
      }
    }`,
    { owner, name },
  );
  const repo = data.repository;
  if (!repo) return null;
  const imported = new Map<string, { number: number; url: string }>();
  for (const issue of repo.issues.nodes) {
    for (const m of issue.body.matchAll(IMPORT_MARKER)) imported.set(m[1]!, { number: issue.number, url: issue.url });
  }
  return {
    id: repo.id, nameWithOwner: repo.nameWithOwner, isPrivate: repo.isPrivate, imported,
    labels: repo.labels.nodes, assignees: repo.assignableUsers.nodes, milestones: repo.milestones.nodes,
    issueTypes: repo.issueTypes?.nodes ?? [],
  };
}

/** Existing issues an import puts sub-issues under: number → id and title. Read token. */
export async function readIssuesByNumber(client: GitHubClient, owner: string, name: string, numbers: number[]): Promise<Map<number, { id: string; title: string }>> {
  const wanted = [...new Set(numbers)].filter((n) => Number.isInteger(n) && n > 0 && n < 10_000_000).slice(0, 100);
  const found = new Map<number, { id: string; title: string }>();
  if (!wanted.length) return found;
  // One alias per number; the numbers are checked integers, never text.
  const fields = wanted.map((n) => `i${n}: issue(number: ${n}) { id title }`).join('\n');
  const data = await client.query<{ repository: Record<string, { id: string; title: string } | null> | null }>(
    `query GlossIssueIds($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${fields} } }`,
    { owner, name },
  ).catch((err) => {
    // A missing number is a NOT_FOUND error for the whole query: look them up one by one instead.
    if (err instanceof GitHubError && err.kind === 'not_found' && wanted.length > 1) return null;
    if (err instanceof GitHubError && err.kind === 'not_found') return { repository: {} as Record<string, { id: string; title: string } | null> };
    throw err;
  });
  if (data === null) {
    for (const n of wanted) for (const [k, v] of await readIssuesByNumber(client, owner, name, [n])) found.set(k, v);
    return found;
  }
  for (const n of wanted) {
    const issue = data.repository?.[`i${n}`];
    if (issue) found.set(n, issue);
  }
  return found;
}
