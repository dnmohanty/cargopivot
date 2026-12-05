import { describe, expect, it } from "vitest";
import {
  buildTwgOperationName,
  clampTwgPageSize,
  executeTwgQuery,
  fetchIssueGraphContext,
  type GraphHttpResponse
} from "../src/context/twgClient";

function mockResponse(status: number, body: unknown): GraphHttpResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body;
    }
  };
}

describe("Teamwork Graph safety wrapper", () => {
  it("enforces cargopivot_<operation> naming with minimum 4-char operation suffix", () => {
    expect(buildTwgOperationName("issueLinkedPages")).toBe("cargopivot_issueLinkedPages");
    expect(() => buildTwgOperationName("abc")).toThrow("4-80");
    expect(() => buildTwgOperationName("bad-name")).toThrow("4-80");
  });

  it("hard-caps requested page size to 25 rows", () => {
    expect(clampTwgPageSize(100)).toBe(25);
    expect(clampTwgPageSize(25)).toBe(25);
    expect(clampTwgPageSize(10)).toBe(10);
    expect(clampTwgPageSize(0)).toBe(1);
  });

  it("fails closed when Teamwork Graph returns HTTP 200 with DataFetchingException", async () => {
    const result = await executeTwgQuery(
      "issueLinkedPages",
      (op) => `query ${op} { graphStore { __typename } }`,
      { first: 50 },
      {
        requester: async (_q, vars) => {
          expect(vars.first).toBe(25);
          return mockResponse(200, {
            data: null,
            errors: [{ message: "DataFetchingException: missing operation name" }]
          });
        },
        sleep: async () => undefined
      }
    );

    expect(result.ok).toBe(false);
    expect(result.errorMessage).toContain("DataFetchingException");
  });

  it("retries 429 rate limits with backoff and succeeds on next attempt", async () => {
    let calls = 0;
    const result = await executeTwgQuery<{ ping: boolean }>(
      "retryCheck",
      (op) => `query ${op} { ping }`,
      {},
      {
        requester: async () => {
          calls += 1;
          if (calls === 1) {
            return mockResponse(429, { message: "Too Many Requests" });
          }
          return mockResponse(200, { data: { ping: true } });
        },
        sleep: async () => undefined
      }
    );

    expect(calls).toBe(2);
    expect(result.ok).toBe(true);
    expect(result.data?.ping).toBe(true);
  });

  it("paginates across multiple 25-row pages and extracts Confluence page IDs", async () => {
    let pageCalls = 0;
    const context = await fetchIssueGraphContext("cloud-123", "10045", {
      requester: async (query, vars) => {
        expect(query).toContain("query cargopivot_issueLinkedPages");
        expect(vars.first).toBe(25);
        pageCalls += 1;
        if (pageCalls === 1) {
          return mockResponse(200, {
            data: {
              graphStore: {
                issueHasLinkedConfluencePage: {
                  edges: [
                    { node: { id: "ari:cloud:confluence:cloud-123:page/11111" } }
                  ],
                  pageInfo: { hasNextPage: true, endCursor: "cursor-2" }
                }
              }
            }
          });
        }
        return mockResponse(200, {
          data: {
            graphStore: {
              issueHasLinkedConfluencePage: {
                edges: [
                  { node: { id: "ari:cloud:confluence:cloud-123:page/22222" } }
                ],
                pageInfo: { hasNextPage: false, endCursor: null }
              }
            }
          }
        });
      },
      sleep: async () => undefined
    });

    expect(pageCalls).toBe(2);
    expect(context.ok).toBe(true);
    expect(context.status).toBe("LIVE");
    expect(context.linkedPageIds).toEqual(["11111", "22222"]);
    expect(context.nodesTraversed).toBe(2);
  });
});
