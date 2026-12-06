import {
  applyTariffOverrides,
  extractTablesFromAdf,
  formatUsdCents,
  getDefaultCarrierLanes,
  getDefaultCitations,
  getDefaultSlaRules,
  getRotterdamSampleScenario,
  parseCarrierLanesFromTables,
  parseDisruptionText,
  parseSlaRulesFromTables,
  parseTariffOverridesFromTables,
  type AdfNode,
  type CarrierLane,
  type DisruptionInput,
  type DownstreamDependency,
  type PolicyCitation,
  type ReroutePlan,
  type SlaRule
} from "@cargopivot/solver";
import type { ContextSource, ExecutionSummary } from "../a2a/types.js";

export interface AtlassianCallAuth {
  apiBaseUrl: string;
  cloudId: string;
  userOAuthToken?: string;
}

export interface LoadedDisruptionContext {
  disruption: DisruptionInput;
  projectKey: string;
  contextSource: ContextSource;
  graphNodesTraversed: number;
  notes: string[];
}

export interface AtlassianBridge {
  loadDisruptionContext(
    auth: AtlassianCallAuth,
    issueKey: string
  ): Promise<LoadedDisruptionContext>;
  executeApprovedPlan(
    auth: AtlassianCallAuth,
    params: {
      issueKey: string;
      projectKey: string;
      disruption: DisruptionInput;
      plan: ReroutePlan;
      idempotencyKey: string;
    }
  ): Promise<ExecutionSummary>;
}

const RETRYABLE_STATUS = new Set([429, 502, 503, 504]);

async function fetchWithBackoff(
  url: string,
  init: RequestInit,
  maxAttempts = 3
): Promise<Response> {
  let lastResponse: Response | null = null;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const res = await fetch(url, init);
    lastResponse = res;
    if (!RETRYABLE_STATUS.has(res.status)) {
      return res;
    }
    const baseDelay = 250 * 2 ** attempt;
    const jitter = Math.floor(Math.random() * 100);
    await new Promise((resolve) => setTimeout(resolve, baseDelay + jitter));
  }
  if (!lastResponse) {
    throw new Error("Network request failed without response");
  }
  return lastResponse;
}

function extractPlainTextFromAdf(node: unknown): string {
  if (!node || typeof node !== "object") {
    return "";
  }
  const typed = node as AdfNode;
  if (typed.type === "text" && typeof typed.text === "string") {
    return typed.text;
  }
  if (!Array.isArray(typed.content)) {
    return "";
  }
  return typed.content.map(extractPlainTextFromAdf).join(" ").replace(/\s+/g, " ").trim();
}

function parseDependencyMeta(
  issueKey: string,
  summary: string,
  descriptionText: string,
  ownerAccountId: string,
  ownerName: string,
  fallbackIndex: number
): DownstreamDependency {
  const combined = `${summary}\n${descriptionText}`;
  const unitsMatch = combined.match(/(\d+)\s*units?/i);
  const dueMatch = combined.match(/due\s*(?:in\s*)?(?:day\s*\+?)?(\d+)/i);
  const downtimeMatch = combined.match(/downtime[:\s]*\$?(\d+(?:,\d{3})*)/i);
  const tierMatch = combined.match(/sla\s*tier[:\s]*([A-Z0-9-]+)/i);

  const isCritical = /line\s*2|critical|urgent/i.test(combined);
  const defaultUnits = fallbackIndex === 0 ? 30 : 90;
  const defaultDue = fallbackIndex === 0 ? 4 : 7;
  const defaultDowntimeCents = isCritical ? 400000 : 150000;

  return {
    issueKey,
    title: summary || `Downstream Work Item ${issueKey}`,
    ownerAccountId: ownerAccountId || `owner-${fallbackIndex + 1}`,
    ownerName: ownerName || "Operations Owner",
    unitsRequired: unitsMatch?.[1] ? Number(unitsMatch[1]) : defaultUnits,
    dueInDays: dueMatch?.[1] ? Number(dueMatch[1]) : defaultDue,
    dailyDowntimeCents: downtimeMatch?.[1]
      ? Number(downtimeMatch[1].replace(/,/g, "")) * 100
      : defaultDowntimeCents,
    slaTierId: tierMatch?.[1]?.toUpperCase() ?? (isCritical ? "OEM-CRITICAL" : "OEM-STANDARD")
  };
}

function apiOrigin(baseUrl: string): string {
  return baseUrl.replace(/\/ex\/(?:jira|confluence)\/[^/]+.*$/, "").replace(/\/$/, "");
}

function buildHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/json",
    "Content-Type": "application/json"
  };
}

async function queryTeamworkGraphNeighbors(
  auth: AtlassianCallAuth,
  issueId: string
): Promise<{ ok: boolean; linkedNodeCount: number; confluencePageIds: string[] }> {
  if (!auth.userOAuthToken || !auth.apiBaseUrl) {
    return { ok: false, linkedNodeCount: 0, confluencePageIds: [] };
  }

  const issueAri = `ari:cloud:jira:${auth.cloudId}:issue/${issueId}`;
  const query = `
    query cargopivot_issueGraphContext($id: ID!, $first: Int!) {
      graphStore {
        issueHasLinkedConfluencePage(id: $id, first: $first) {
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
  `;

  try {
    const res = await fetchWithBackoff(`${apiOrigin(auth.apiBaseUrl)}/gateway/api/graphql`, {
      method: "POST",
      headers: buildHeaders(auth.userOAuthToken),
      body: JSON.stringify({
        operationName: "cargopivot_issueGraphContext",
        query,
        variables: { id: issueAri, first: 25 }
      })
    });

    if (!res.ok) {
      return { ok: false, linkedNodeCount: 0, confluencePageIds: [] };
    }

    const json = (await res.json()) as {
      data?: {
        graphStore?: {
          issueHasLinkedConfluencePage?: {
            edges?: Array<{ node?: { id?: string } }>;
          };
        };
      };
      errors?: Array<{ message?: string }>;
    };

    if (Array.isArray(json.errors) && json.errors.length > 0) {
      return { ok: false, linkedNodeCount: 0, confluencePageIds: [] };
    }

    const edges = json.data?.graphStore?.issueHasLinkedConfluencePage?.edges ?? [];
    const confluencePageIds: string[] = [];
    for (const edge of edges) {
      const nodeId = edge.node?.id ?? "";
      const pageMatch = nodeId.match(/page\/(\d+)$/);
      if (pageMatch?.[1]) {
        confluencePageIds.push(pageMatch[1]);
      }
    }

    return {
      ok: true,
      linkedNodeCount: edges.length,
      confluencePageIds
    };
  } catch {
    return { ok: false, linkedNodeCount: 0, confluencePageIds: [] };
  }
}

interface ConfluencePolicyBundle {
  lanes: CarrierLane[];
  slaRules: SlaRule[];
  citations: PolicyCitation[];
  spaceId?: string;
}

async function fetchConfluencePolicies(
  auth: AtlassianCallAuth
): Promise<ConfluencePolicyBundle> {
  if (!auth.userOAuthToken || !auth.apiBaseUrl) {
    return { lanes: [], slaRules: [], citations: [] };
  }

  const base = `${apiOrigin(auth.apiBaseUrl)}/ex/confluence/${auth.cloudId}/wiki`;
  const headers = buildHeaders(auth.userOAuthToken);
  const cql = encodeURIComponent(
    'type = "page" AND (title ~ "Carrier Rate Card" OR title ~ "SLA Penalty" OR title ~ "Tariff Rules")'
  );

  try {
    const searchRes = await fetchWithBackoff(
      `${base}/rest/api/content/search?cql=${cql}&limit=10`,
      { method: "GET", headers }
    );
    if (!searchRes.ok) {
      return { lanes: [], slaRules: [], citations: [] };
    }

    const searchJson = (await searchRes.json()) as {
      results?: Array<{ id?: string; title?: string; _links?: { webui?: string } }>;
    };
    const pages = searchJson.results ?? [];
    if (pages.length === 0) {
      return { lanes: [], slaRules: [], citations: [] };
    }

    let parsedLanes: CarrierLane[] = [];
    let parsedSlaRules: SlaRule[] = [];
    let tariffOverrides = new Map<string, number>();
    const citations: PolicyCitation[] = [];
    let discoveredSpaceId: string | undefined;

    for (const page of pages) {
      if (!page.id) {
        continue;
      }
      const pageRes = await fetchWithBackoff(
        `${base}/api/v2/pages/${page.id}?body-format=atlas_doc_format`,
        { method: "GET", headers }
      );
      if (!pageRes.ok) {
        continue;
      }
      const pageJson = (await pageRes.json()) as {
        id?: string;
        title?: string;
        spaceId?: string;
        version?: { number?: number };
        body?: { atlas_doc_format?: { value?: string } };
      };
      if (!discoveredSpaceId && pageJson.spaceId) {
        discoveredSpaceId = pageJson.spaceId;
      }
      const rawAdf = pageJson.body?.atlas_doc_format?.value;
      if (!rawAdf) {
        continue;
      }
      let doc: AdfNode;
      try {
        doc = JSON.parse(rawAdf) as AdfNode;
      } catch {
        continue;
      }

      const tables = extractTablesFromAdf(doc);
      const lanes = parseCarrierLanesFromTables(tables);
      const slaRules = parseSlaRulesFromTables(tables);
      const overrides = parseTariffOverridesFromTables(tables);

      if (lanes.length > 0) {
        parsedLanes = lanes;
      }
      if (slaRules.length > 0) {
        parsedSlaRules = slaRules;
      }
      if (overrides.size > 0) {
        tariffOverrides = overrides;
      }

      if (lanes.length > 0 || slaRules.length > 0 || overrides.size > 0) {
        citations.push({
          sourceType: "CONFLUENCE",
          pageId: pageJson.id ?? page.id,
          title: pageJson.title ?? page.title ?? "Confluence Policy",
          version: pageJson.version?.number
        });
      }
    }

    if (parsedLanes.length > 0 && tariffOverrides.size > 0) {
      parsedLanes = applyTariffOverrides(parsedLanes, tariffOverrides);
    }

    return {
      lanes: parsedLanes,
      slaRules: parsedSlaRules,
      citations,
      spaceId: discoveredSpaceId
    };
  } catch {
    return { lanes: [], slaRules: [], citations: [] };
  }
}

function buildTextAdfDocument(paragraphs: string[]): Record<string, unknown> {
  return {
    type: "doc",
    version: 1,
    content: paragraphs.map((text) => ({
      type: "paragraph",
      content: [{ type: "text", text }]
    }))
  };
}

export class LiveAtlassianBridge implements AtlassianBridge {
  public async loadDisruptionContext(
    auth: AtlassianCallAuth,
    issueKey: string
  ): Promise<LoadedDisruptionContext> {
    const sample = getRotterdamSampleScenario();
    const projectKey = issueKey.split("-")[0] ?? "CP";

    if (!auth.userOAuthToken || !auth.apiBaseUrl) {
      return {
        disruption: { ...sample, issueKey },
        projectKey,
        contextSource: "SANDBOX_FALLBACK",
        graphNodesTraversed: sample.dependencies.length + sample.citations.length,
        notes: ["Running with canonical sandbox policy defaults (no user OAuth token forwarded)."]
      };
    }

    const jiraBase = `${apiOrigin(auth.apiBaseUrl)}/ex/jira/${auth.cloudId}/rest/api/3`;
    const headers = buildHeaders(auth.userOAuthToken);
    const notes: string[] = [];

    try {
      const issueRes = await fetchWithBackoff(
        `${jiraBase}/issue/${encodeURIComponent(issueKey)}?fields=summary,description,issuelinks,project,assignee`,
        { method: "GET", headers }
      );

      if (!issueRes.ok) {
        return {
          disruption: { ...sample, issueKey },
          projectKey,
          contextSource: "SANDBOX_FALLBACK",
          graphNodesTraversed: sample.dependencies.length,
          notes: [`Jira issue ${issueKey} lookup returned HTTP ${issueRes.status}; used sandbox baseline.`]
        };
      }

      const issueJson = (await issueRes.json()) as {
        id?: string;
        key?: string;
        fields?: {
          summary?: string;
          description?: unknown;
          project?: { key?: string };
          issuelinks?: Array<{
            inwardIssue?: { key?: string; fields?: { summary?: string } };
            outwardIssue?: { key?: string; fields?: { summary?: string } };
          }>;
        };
      };

      const resolvedProjectKey = issueJson.fields?.project?.key ?? projectKey;
      const summary = issueJson.fields?.summary ?? "";
      const descriptionText = extractPlainTextFromAdf(issueJson.fields?.description);
      const parsed = parseDisruptionText(summary, descriptionText);

      const twg = issueJson.id
        ? await queryTeamworkGraphNeighbors(auth, issueJson.id)
        : { ok: false, linkedNodeCount: 0, confluencePageIds: [] };

      const linkedKeys = new Set<string>();
      for (const link of issueJson.fields?.issuelinks ?? []) {
        const key = link.outwardIssue?.key ?? link.inwardIssue?.key;
        if (key && key !== issueKey) {
          linkedKeys.add(key);
        }
      }

      const dependencies: DownstreamDependency[] = [];
      let depIdx = 0;
      for (const linkedKey of linkedKeys) {
        const depRes = await fetchWithBackoff(
          `${jiraBase}/issue/${encodeURIComponent(linkedKey)}?fields=summary,description,assignee`,
          { method: "GET", headers }
        );
        if (!depRes.ok) {
          continue;
        }
        const depJson = (await depRes.json()) as {
          fields?: {
            summary?: string;
            description?: unknown;
            assignee?: { accountId?: string; displayName?: string };
          };
        };
        const depDesc = extractPlainTextFromAdf(depJson.fields?.description);
        dependencies.push(
          parseDependencyMeta(
            linkedKey,
            depJson.fields?.summary ?? linkedKey,
            depDesc,
            depJson.fields?.assignee?.accountId ?? "",
            depJson.fields?.assignee?.displayName ?? "Operations Owner",
            depIdx
          )
        );
        depIdx += 1;
      }

      const confluenceBundle = await fetchConfluencePolicies(auth);
      const lanes =
        confluenceBundle.lanes.length > 0
          ? confluenceBundle.lanes
          : getDefaultCarrierLanes(parsed.delayDays);
      const slaRules =
        confluenceBundle.slaRules.length > 0
          ? confluenceBundle.slaRules
          : getDefaultSlaRules();
      const citations =
        confluenceBundle.citations.length > 0
          ? confluenceBundle.citations
          : getDefaultCitations();

      if (confluenceBundle.citations.length === 0) {
        notes.push("Confluence policy pages not found; using embedded fallback rate and SLA tables.");
      }

      const contextSource: ContextSource =
        twg.ok && twg.linkedNodeCount > 0
          ? "TEAMWORK_GRAPH"
          : "JIRA_CONFLUENCE_REST";

      if (contextSource !== "TEAMWORK_GRAPH") {
        notes.push("Teamwork Graph returned no linked nodes or lacked site scope; fell back cleanly to Jira/Confluence REST.");
      }

      return {
        disruption: {
          issueKey: issueJson.key ?? issueKey,
          containerId: parsed.containerId,
          originPort: parsed.originPort,
          blockedPort: parsed.blockedPort,
          totalUnits: parsed.totalUnits,
          delayDays: parsed.delayDays,
          unitValueCents: parsed.unitValueCents,
          dependencies: dependencies.length > 0 ? dependencies : sample.dependencies,
          lanes,
          slaRules,
          citations
        },
        projectKey: resolvedProjectKey,
        contextSource,
        graphNodesTraversed:
          twg.linkedNodeCount + dependencies.length + citations.length,
        notes
      };
    } catch {
      return {
        disruption: { ...sample, issueKey },
        projectKey,
        contextSource: "SANDBOX_FALLBACK",
        graphNodesTraversed: sample.dependencies.length,
        notes: ["Encountered network error querying Atlassian REST; used canonical sandbox scenario."]
      };
    }
  }

  public async executeApprovedPlan(
    auth: AtlassianCallAuth,
    params: {
      issueKey: string;
      projectKey: string;
      disruption: DisruptionInput;
      plan: ReroutePlan;
      idempotencyKey: string;
    }
  ): Promise<ExecutionSummary> {
    const baseSubtaskSpecs = [
      {
        summary: `[CargoPivot] Execute Carrier Booking — ${params.plan.title}`,
        description: `Container ${params.disruption.containerId}. Approved plan: ${params.plan.title}. Cash outlay: ${formatUsdCents(params.plan.cashOutlayCents)}. Decision hash: ${params.plan.decisionHash}.`
      },
      {
        summary: `[CargoPivot] File Customs Manifest Amendment — ${params.disruption.containerId}`,
        description: `Amend customs declaration for ${params.disruption.blockedPort} reroute legs (${params.plan.legs.map((l) => `${l.units}u ${l.laneName}`).join(" + ")}). Decision hash: ${params.plan.decisionHash}.`
      },
      {
        summary: `[CargoPivot] Dispatch Revised Factory & OEM ETA Notice — ${params.disruption.containerId}`,
        description: `Notify downstream stakeholders (${params.disruption.dependencies.map((d) => d.issueKey).join(", ")}). Max delay: ${params.plan.maxLateDays} days. Net savings vs hold: ${formatUsdCents(params.plan.netSavingsVsHoldCents)}.`
      }
    ];

    if (!auth.userOAuthToken || !auth.apiBaseUrl) {
      return {
        idempotencyKey: params.idempotencyKey,
        decisionHash: params.plan.decisionHash,
        approvedOptionLabel: params.plan.optionLabel ?? "A",
        approvedPlanTitle: params.plan.title,
        createdSubtasks: baseSubtaskSpecs.map((spec, idx) => ({
          key: `${params.projectKey}-SIM-${idx + 1}`,
          summary: spec.summary
        })),
        reusedExistingExecution: false,
        jiraCommentPosted: false,
        confluenceStatus: "SKIPPED_NO_CONFLUENCE"
      };
    }

    const jiraBase = `${apiOrigin(auth.apiBaseUrl)}/ex/jira/${auth.cloudId}/rest/api/3`;
    const headers = buildHeaders(auth.userOAuthToken);

    const existingJql = encodeURIComponent(`labels = "${params.idempotencyKey}"`);
    const existingRes = await fetchWithBackoff(
      `${jiraBase}/search/jql?jql=${existingJql}&fields=summary&maxResults=10`,
      { method: "GET", headers }
    );

    if (existingRes.ok) {
      const existingJson = (await existingRes.json()) as {
        issues?: Array<{ key?: string; fields?: { summary?: string } }>;
      };
      const existingIssues = existingJson.issues ?? [];
      if (existingIssues.length > 0) {
        return {
          idempotencyKey: params.idempotencyKey,
          decisionHash: params.plan.decisionHash,
          approvedOptionLabel: params.plan.optionLabel ?? "A",
          approvedPlanTitle: params.plan.title,
          createdSubtasks: existingIssues
            .filter((i): i is { key: string; fields?: { summary?: string } } => Boolean(i.key))
            .map((i) => ({
              key: i.key,
              summary: i.fields?.summary ?? i.key
            })),
          reusedExistingExecution: true,
          jiraCommentPosted: true,
          confluenceStatus: "REUSED"
        };
      }
    }

    let issueTypeName = "Sub-task";
    let useParentField = true;

    const metaRes = await fetchWithBackoff(
      `${jiraBase}/issue/createmeta/${encodeURIComponent(params.projectKey)}/issuetypes`,
      { method: "GET", headers }
    );
    if (metaRes.ok) {
      const metaJson = (await metaRes.json()) as {
        issueTypes?: Array<{ name?: string; subtask?: boolean }>;
      };
      const subtaskType = metaJson.issueTypes?.find((t) => t.subtask === true);
      const taskType = metaJson.issueTypes?.find((t) => t.subtask !== true);
      if (subtaskType?.name) {
        issueTypeName = subtaskType.name;
        useParentField = true;
      } else if (taskType?.name) {
        issueTypeName = taskType.name;
        useParentField = false;
      }
    }

    const createdSubtasks: Array<{ key: string; summary: string }> = [];

    for (const spec of baseSubtaskSpecs) {
      const fields: Record<string, unknown> = {
        project: { key: params.projectKey },
        summary: spec.summary,
        description: buildTextAdfDocument([spec.description]),
        issuetype: { name: issueTypeName },
        labels: ["cargopivot-recovery", params.idempotencyKey]
      };
      if (useParentField) {
        fields.parent = { key: params.issueKey };
      }

      const createRes = await fetchWithBackoff(`${jiraBase}/issue`, {
        method: "POST",
        headers,
        body: JSON.stringify({ fields })
      });

      if (createRes.ok) {
        const created = (await createRes.json()) as { key?: string };
        if (created.key) {
          createdSubtasks.push({ key: created.key, summary: spec.summary });
          if (!useParentField) {
            await fetchWithBackoff(`${jiraBase}/issueLink`, {
              method: "POST",
              headers,
              body: JSON.stringify({
                type: { name: "Relates" },
                inwardIssue: { key: params.issueKey },
                outwardIssue: { key: created.key }
              })
            });
          }
        }
      }
    }

    const commentRes = await fetchWithBackoff(
      `${jiraBase}/issue/${encodeURIComponent(params.issueKey)}/comment`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          body: buildTextAdfDocument([
            `CargoPivot Autonomous Execution Completed — Option ${params.plan.optionLabel ?? "A"}`,
            `Approved Plan: ${params.plan.title}`,
            `Cash Outlay: ${formatUsdCents(params.plan.cashOutlayCents)} | Total Exposure: ${formatUsdCents(params.plan.totalExposureCents)} | Net Savings vs Hold: ${formatUsdCents(params.plan.netSavingsVsHoldCents)}`,
            `Created Recovery Work Items: ${createdSubtasks.map((s) => s.key).join(", ") || "None"}`,
            `SHA-256 Decision Hash: ${params.plan.decisionHash}`
          ])
        })
      }
    );

    const confluenceResult = await this.createConfluenceDeviationRecord(
      auth,
      params,
      createdSubtasks
    );

    return {
      idempotencyKey: params.idempotencyKey,
      decisionHash: params.plan.decisionHash,
      approvedOptionLabel: params.plan.optionLabel ?? "A",
      approvedPlanTitle: params.plan.title,
      createdSubtasks,
      reusedExistingExecution: false,
      jiraCommentPosted: commentRes.ok,
      confluencePage: confluenceResult.page,
      confluenceStatus: confluenceResult.status
    };
  }

  private async createConfluenceDeviationRecord(
    auth: AtlassianCallAuth,
    params: {
      issueKey: string;
      disruption: DisruptionInput;
      plan: ReroutePlan;
    },
    createdSubtasks: Array<{ key: string; summary: string }>
  ): Promise<{
    page?: { id: string; title: string; url?: string };
    status: "CREATED" | "SKIPPED_NO_CONFLUENCE" | "SKIPPED_ERROR";
  }> {
    if (!auth.userOAuthToken || !auth.apiBaseUrl) {
      return { status: "SKIPPED_NO_CONFLUENCE" };
    }

    const confBase = `${apiOrigin(auth.apiBaseUrl)}/ex/confluence/${auth.cloudId}/wiki`;
    const headers = buildHeaders(auth.userOAuthToken);

    try {
      const spacesRes = await fetchWithBackoff(`${confBase}/api/v2/spaces?limit=5`, {
        method: "GET",
        headers
      });
      if (!spacesRes.ok) {
        return { status: "SKIPPED_NO_CONFLUENCE" };
      }
      const spacesJson = (await spacesRes.json()) as {
        results?: Array<{ id?: string }>;
      };
      const spaceId = spacesJson.results?.[0]?.id;
      if (!spaceId) {
        return { status: "SKIPPED_NO_CONFLUENCE" };
      }

      const title = `Freight Deviation Record — ${params.disruption.containerId} (${params.issueKey}) [${params.plan.decisionHash.slice(0, 8)}]`;
      const adfValue = JSON.stringify(
        buildTextAdfDocument([
          `CargoPivot Approved Freight Deviation & Cost Record`,
          `Jira Disruption Issue: ${params.issueKey} | Container: ${params.disruption.containerId}`,
          `Approved Strategy: Option ${params.plan.optionLabel ?? "A"} — ${params.plan.title}`,
          `Direct Cash Outlay: ${formatUsdCents(params.plan.cashOutlayCents)} | SLA + Downtime: ${formatUsdCents(params.plan.slaPenaltyCents + params.plan.downtimeCostCents)} | Total Exposure: ${formatUsdCents(params.plan.totalExposureCents)}`,
          `Net Savings vs Hold Baseline: ${formatUsdCents(params.plan.netSavingsVsHoldCents)}`,
          `Execution Subtasks: ${createdSubtasks.map((s) => `${s.key} (${s.summary})`).join("; ") || "None"}`,
          `Immutable SHA-256 Decision Hash: ${params.plan.decisionHash}`
        ])
      );

      const createRes = await fetchWithBackoff(`${confBase}/api/v2/pages`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          spaceId,
          status: "current",
          title,
          body: {
            representation: "atlas_doc_format",
            value: adfValue
          }
        })
      });

      if (!createRes.ok) {
        return { status: "SKIPPED_ERROR" };
      }

      const pageJson = (await createRes.json()) as {
        id?: string;
        title?: string;
        _links?: { webui?: string };
      };

      return {
        status: "CREATED",
        page: {
          id: pageJson.id ?? "unknown",
          title: pageJson.title ?? title,
          url: pageJson._links?.webui
        }
      };
    } catch {
      return { status: "SKIPPED_ERROR" };
    }
  }
}
