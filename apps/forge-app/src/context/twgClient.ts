import api from "@forge/api";

export interface GraphHttpResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

export type GraphRequester = (
  query: string,
  variables: Record<string, unknown>
) => Promise<GraphHttpResponse>;

export interface TwgQueryOptions {
  requester?: GraphRequester;
  sleep?: (ms: number) => Promise<void>;
  maxAttempts?: number;
}

export interface TwgQueryResult<T> {
  ok: boolean;
  data?: T;
  errorMessage?: string;
  rateLimited?: boolean;
}

export interface TwgIssueContext {
  ok: boolean;
  status: "LIVE" | "PARTIAL" | "UNAVAILABLE";
  linkedPageIds: string[];
  linkedIssueIds: string[];
  nodesTraversed: number;
  warnings: string[];
}

interface GraphErrorItem {
  message?: string;
  extensions?: {
    code?: string;
    errorType?: string;
  };
}

interface GraphPayload<T> {
  data?: T;
  errors?: GraphErrorItem[];
}

interface PageEdgeConnection {
  edges?: Array<{ node?: { id?: string } }>;
  pageInfo?: {
    hasNextPage?: boolean;
    endCursor?: string | null;
  };
}

interface LinkedPagesResponse {
  graphStore?: {
    issueHasLinkedConfluencePage?: PageEdgeConnection;
  };
}

const RETRYABLE_HTTP_STATUS = new Set([429, 502, 503, 504]);
const OPERATION_SUFFIX_REGEX = /^[a-zA-Z0-9]{4,80}$/;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function defaultRequester(
  query: string,
  variables: Record<string, unknown>
): Promise<GraphHttpResponse> {
  return api.asUser().requestGraph(query, variables);
}

export function buildTwgOperationName(operationSuffix: string): string {
  if (!OPERATION_SUFFIX_REGEX.test(operationSuffix)) {
    throw new Error("Teamwork Graph operation suffix must be 4-80 alphanumeric characters");
  }
  return `cargopivot_${operationSuffix}`;
}

export function clampTwgPageSize(requested: number): number {
  if (!Number.isFinite(requested)) {
    return 25;
  }
  return Math.max(1, Math.min(25, Math.floor(requested)));
}

function isRateLimitError(errors: GraphErrorItem[]): boolean {
  return errors.some((err) => {
    const msg = (err.message ?? "").toUpperCase();
    const code = (err.extensions?.code ?? "").toUpperCase();
    const errType = (err.extensions?.errorType ?? "").toUpperCase();
    return (
      msg.includes("RATE_LIMIT") ||
      msg.includes("429") ||
      code.includes("RATE_LIMIT") ||
      errType.includes("RATE_LIMIT")
    );
  });
}

export async function executeTwgQuery<T>(
  operationSuffix: string,
  buildQuery: (operationName: string) => string,
  variables: Record<string, unknown>,
  options: TwgQueryOptions = {}
): Promise<TwgQueryResult<T>> {
  const operationName = buildTwgOperationName(operationSuffix);
  const query = buildQuery(operationName);
  const requester = options.requester ?? defaultRequester;
  const sleep = options.sleep ?? defaultSleep;
  const maxAttempts = options.maxAttempts ?? 3;

  const normalizedVars: Record<string, unknown> = { ...variables };
  if (typeof normalizedVars.first === "number") {
    normalizedVars.first = clampTwgPageSize(normalizedVars.first);
  }

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      const response = await requester(query, normalizedVars);

      if (RETRYABLE_HTTP_STATUS.has(response.status)) {
        if (attempt < maxAttempts - 1) {
          const delayMs = 200 * 2 ** attempt + Math.floor(Math.random() * 80);
          await sleep(delayMs);
          continue;
        }
        return {
          ok: false,
          rateLimited: response.status === 429,
          errorMessage: `Teamwork Graph HTTP ${response.status}`
        };
      }

      if (!response.ok) {
        return {
          ok: false,
          errorMessage: `Teamwork Graph HTTP ${response.status}`
        };
      }

      const payload = (await response.json()) as GraphPayload<T>;
      const errors = Array.isArray(payload.errors) ? payload.errors : [];

      if (errors.length > 0) {
        const rateLimited = isRateLimitError(errors);
        if (rateLimited && attempt < maxAttempts - 1) {
          const delayMs = 200 * 2 ** attempt + Math.floor(Math.random() * 80);
          await sleep(delayMs);
          continue;
        }
        const firstMsg = errors[0]?.message ?? "GraphQL error";
        return {
          ok: false,
          rateLimited,
          errorMessage: firstMsg
        };
      }

      if (payload.data === undefined || payload.data === null) {
        return {
          ok: false,
          errorMessage: "Teamwork Graph returned empty data"
        };
      }

      return {
        ok: true,
        data: payload.data
      };
    } catch (err) {
      if (attempt < maxAttempts - 1) {
        const delayMs = 200 * 2 ** attempt + Math.floor(Math.random() * 80);
        await sleep(delayMs);
        continue;
      }
      return {
        ok: false,
        errorMessage: err instanceof Error ? err.message : "Teamwork Graph request failed"
      };
    }
  }

  return {
    ok: false,
    errorMessage: "Teamwork Graph attempts exhausted"
  };
}

export async function fetchIssueGraphContext(
  cloudId: string,
  issueId: string,
  options: TwgQueryOptions = {}
): Promise<TwgIssueContext> {
  if (!cloudId || !issueId) {
    return {
      ok: false,
      status: "UNAVAILABLE",
      linkedPageIds: [],
      linkedIssueIds: [],
      nodesTraversed: 0,
      warnings: ["Missing cloudId or issueId for Teamwork Graph lookup."]
    };
  }

  const issueAri = `ari:cloud:jira:${cloudId}:issue/${issueId}`;
  const linkedPageIds = new Set<string>();
  const warnings: string[] = [];
  let cursor: string | null = null;
  let pagesFetched = 0;
  let hadPartialFailure = false;
  let anySucceeded = false;

  while (pagesFetched < 4) {
    const result: TwgQueryResult<LinkedPagesResponse> =
      await executeTwgQuery<LinkedPagesResponse>(
        "issueLinkedPages",
        (opName) => `
          query ${opName}($id: ID!, $first: Int!, $after: String) {
            graphStore {
              issueHasLinkedConfluencePage(id: $id, first: $first, after: $after) {
                edges {
                  node {
                    id
                  }
                }
                pageInfo {
                  hasNextPage
                  endCursor
                }
              }
            }
          }
        `,
        {
          id: issueAri,
          first: 25,
          after: cursor
        },
        options
      );

    if (!result.ok) {
      if (result.errorMessage) {
        warnings.push(result.errorMessage);
      }
      if (anySucceeded) {
        hadPartialFailure = true;
      }
      break;
    }

    anySucceeded = true;
    const connection = result.data?.graphStore?.issueHasLinkedConfluencePage;
    const edges = connection?.edges ?? [];

    for (const edge of edges) {
      const nodeId = edge.node?.id ?? "";
      const match = nodeId.match(/page\/(\d+)$/);
      if (match?.[1]) {
        linkedPageIds.add(match[1]);
      }
    }

    pagesFetched += 1;
    if (connection?.pageInfo?.hasNextPage && connection.pageInfo.endCursor) {
      cursor = connection.pageInfo.endCursor;
    } else {
      break;
    }
  }

  if (!anySucceeded) {
    return {
      ok: false,
      status: "UNAVAILABLE",
      linkedPageIds: [],
      linkedIssueIds: [],
      nodesTraversed: 0,
      warnings:
        warnings.length > 0
          ? warnings
          : ["Teamwork Graph query unavailable on this site."]
    };
  }

  const pageList = [...linkedPageIds];
  return {
    ok: true,
    status: hadPartialFailure ? "PARTIAL" : "LIVE",
    linkedPageIds: pageList,
    linkedIssueIds: [],
    nodesTraversed: pageList.length,
    warnings
  };
}
