// Read-only GraphQL queries. Field names checked against GitHub's schema
// by introspection (Dec 2026).
import type { GitHubClient } from './client.js';
import type { IssueState, LinkedPR } from '../status.js';
import type { IssueScope } from '../store.js';

export async function verifyRepo(client: GitHubClient, owner: string, name: string) {
  const data = await client.query<{ repository: { id: string; nameWithOwner: string; isPrivate: boolean } | null }>(
    `query Verify($owner: String!, $name: String!) {
      repository(owner: $owner, name: $name) { id nameWithOwner isPrivate }
    }`,
    { owner, name },
  );
  return data.repository;
}

export type ProjectSummary = { id: string; number: number; title: string; closed: boolean };

export async function listProjects(client: GitHubClient, owner: string, name: string): Promise<ProjectSummary[]> {
  const data = await client.query<{ repository: { projectsV2: { nodes: ProjectSummary[] } } }>(
    `query Projects($owner: String!, $name: String!) {
      repository(owner: $owner, name: $name) {
        projectsV2(first: 50) { nodes { id number title closed } }
      }
    }`,
    { owner, name },
  );
  return data.repository.projectsV2.nodes.filter(Boolean);
}

export async function listDateFields(client: GitHubClient, projectId: string): Promise<{ id: string; name: string }[]> {
  const data = await client.query<{ node: { fields: { nodes: ({ id: string; name: string; dataType: string } | Record<string, never>)[] } } | null }>(
    `query Fields($id: ID!) {
      node(id: $id) {
        ... on ProjectV2 {
          fields(first: 50) { nodes { ... on ProjectV2Field { id name dataType } } }
        }
      }
    }`,
    { id: projectId },
  );
  const nodes = data.node?.fields.nodes ?? [];
  return nodes
    .filter((f): f is { id: string; name: string; dataType: string } => 'dataType' in f && f.dataType === 'DATE')
    .map(({ id, name }) => ({ id, name }));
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

/** One issue as read from GitHub, normalized. */
export type RawIssue = IssueState & {
  id: string;
  number: number;
  title: string;
  body: string;
  labels: string[];
  author: string | null;
  assignees: string[];
  createdAt: string;
  closedAt: string | null;
  url: string;
};

export const ISSUES_QUERY = `query Issues(
  $owner: String!, $name: String!, $after: String, $filter: IssueFilters,
  $withProject: Boolean!, $target: String!, $withTarget: Boolean!
) {
  repository(owner: $owner, name: $name) {
    issues(first: 50, after: $after, filterBy: $filter, orderBy: { field: CREATED_AT, direction: ASC }) {
      pageInfo { hasNextPage endCursor }
      nodes {
        id number title body state stateReason url createdAt closedAt
        author { login }
        labels(first: 30) { nodes { name } }
        assignees(first: 10) { nodes { login } }
        closedByPullRequestsReferences(first: 10, includeClosedPrs: true) {
          nodes { number state isDraft mergedAt url }
        }
        projectItems(first: 20) @include(if: $withProject) {
          nodes {
            project { id }
            fieldValueByName(name: $target) @include(if: $withTarget) {
              ... on ProjectV2ItemFieldDateValue { date }
            }
          }
        }
      }
    }
  }
}`;

type IssueNode = {
  id: string; number: number; title: string; body: string;
  state: 'OPEN' | 'CLOSED'; stateReason: RawIssue['stateReason'];
  url: string; createdAt: string; closedAt: string | null;
  author: { login: string } | null;
  labels: { nodes: { name: string }[] };
  assignees: { nodes: { login: string }[] };
  closedByPullRequestsReferences: { nodes: LinkedPR[] };
  projectItems?: { nodes: { project: { id: string }; fieldValueByName?: { date?: string } | null }[] };
};

export type IssuesPage = {
  repository: { issues: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: IssueNode[] } } | null;
};

export function normalizeIssue(node: IssueNode, projectId: string | null): RawIssue {
  const item = projectId ? node.projectItems?.nodes.find((n) => n?.project?.id === projectId) : undefined;
  return {
    id: node.id,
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
    prs: node.closedByPullRequestsReferences.nodes.filter(Boolean),
    target: item?.fieldValueByName?.date ?? null,
  };
}

export async function fetchIssues(
  client: GitHubClient,
  opts: {
    owner: string; name: string; scope: IssueScope; projectId: string | null; targetField: string | null;
    onPage?: (fetched: number) => void;
  },
): Promise<RawIssue[]> {
  const filter =
    opts.scope.kind === 'label' ? { labels: [opts.scope.label] }
    : opts.scope.kind === 'milestone' ? { milestoneNumber: String(opts.scope.number) }
    : null;
  const out: RawIssue[] = [];
  let after: string | null = null;
  for (let page = 0; page < 200; page++) { // hard stop at 10,000 issues
    const data: IssuesPage = await client.query<IssuesPage>(ISSUES_QUERY, {
      owner: opts.owner,
      name: opts.name,
      after,
      filter,
      withProject: opts.projectId !== null,
      target: opts.targetField ?? '',
      withTarget: opts.projectId !== null && opts.targetField !== null,
    });
    if (!data.repository) throw new Error(`Repository ${opts.owner}/${opts.name} is not visible to this token.`);
    const { nodes, pageInfo } = data.repository.issues;
    for (const node of nodes) if (node) out.push(normalizeIssue(node, opts.projectId));
    opts.onPage?.(out.length);
    if (!pageInfo.hasNextPage) break;
    after = pageInfo.endCursor;
  }
  return out;
}
