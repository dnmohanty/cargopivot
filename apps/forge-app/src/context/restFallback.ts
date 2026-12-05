import api, { route } from "@forge/api";
import {
  applyTariffOverrides,
  extractTablesFromAdf,
  getDefaultCarrierLanes,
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
  type SlaRule
} from "@cargopivot/solver";
import { getKvsCitations, getKvsPolicyTables } from "./policyStore";
import { fetchIssueGraphContext } from "./twgClient";

export interface ForgeDisruptionContext {
  disruption: DisruptionInput;
  projectKey: string;
  contextSource: "TEAMWORK_GRAPH" | "JIRA_CONFLUENCE_REST" | "KVS_FALLBACK";
  policySource: "CONFLUENCE" | "KVS_FALLBACK";
  badgeTone: "success" | "moved" | "default";
  badgeLabel: string;
  graphNodesTraversed: number;
  notes: string[];
}

interface JiraIssueResponse {
  id?: string;
  key?: string;
  fields?: {
    summary?: string;
    description?: unknown;
    project?: { key?: string };
    assignee?: { accountId?: string; displayName?: string };
    issuelinks?: Array<{
      inwardIssue?: { key?: string };
      outwardIssue?: { key?: string };
    }>;
  };
}

interface ConfluencePageV2 {
  id?: string;
  title?: string;
  spaceId?: string;
  version?: { number?: number };
  _links?: { webui?: string };
  body?: {
    atlas_doc_format?: { value?: string };
  };
}

interface ConfluenceSearchResult {
  results?: Array<{ id?: string; title?: string }>;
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

function parseDependencyIssue(
  issueKey: string,
  summary: string,
  descriptionText: string,
  ownerAccountId: string,
  ownerName: string,
  index: number
): DownstreamDependency {
  const combined = `${summary}\n${descriptionText}`;
  const unitsMatch = combined.match(/(\d+)\s*units?/i);
  const dueMatch = combined.match(/due\s*(?:in\s*)?(?:day\s*\+?)?(\d+)/i);
  const downtimeMatch = combined.match(/downtime[:\s]*\$?(\d+(?:,\d{3})*)/i);
  const tierMatch = combined.match(/sla\s*tier[:\s]*([A-Z0-9-]+)/i);

  const isCritical = /line\s*2|critical|urgent/i.test(combined);
  const defaultUnits = index === 0 ? 30 : 90;
  const defaultDue = index === 0 ? 4 : 7;

  return {
    issueKey,
    title: summary || `Downstream Work Item ${issueKey}`,
    ownerAccountId: ownerAccountId || `owner-${index + 1}`,
    ownerName: ownerName || "Operations Owner",
    unitsRequired: unitsMatch?.[1] ? Number(unitsMatch[1]) : defaultUnits,
    dueInDays: dueMatch?.[1] ? Number(dueMatch[1]) : defaultDue,
    dailyDowntimeCents: downtimeMatch?.[1]
      ? Number(downtimeMatch[1].replace(/,/g, "")) * 100
      : isCritical
        ? 400000
        : 150000,
    slaTierId: tierMatch?.[1]?.toUpperCase() ?? (isCritical ? "OEM-CRITICAL" : "OEM-STANDARD")
  };
}

async function loadConfluencePolicyPages(
  preferredPageIds: string[]
): Promise<{
  lanes: CarrierLane[];
  slaRules: SlaRule[];
  citations: PolicyCitation[];
}> {
  const candidateIds = new Set<string>(preferredPageIds);

  try {
    const cql =
      'type = "page" AND (title ~ "Carrier Rate Card" OR title ~ "SLA Penalty" OR title ~ "Tariff Rules")';
    const searchRes = await api
      .asUser()
      .requestConfluence(route`/wiki/rest/api/content/search?cql=${cql}&limit=10`, {
        headers: { Accept: "application/json" }
      });

    if (searchRes.ok) {
      const searchJson = (await searchRes.json()) as ConfluenceSearchResult;
      for (const item of searchJson.results ?? []) {
        if (item.id) {
          candidateIds.add(item.id);
        }
      }
    }
  } catch {
    if (candidateIds.size === 0) {
      return { lanes: [], slaRules: [], citations: [] };
    }
  }

  let parsedLanes: CarrierLane[] = [];
  let parsedSlaRules: SlaRule[] = [];
  let tariffOverrides = new Map<string, number>();
  const citations: PolicyCitation[] = [];

  for (const pageId of candidateIds) {
    try {
      const pageRes = await api
        .asUser()
        .requestConfluence(
          route`/wiki/api/v2/pages/${pageId}?body-format=atlas_doc_format`,
          { headers: { Accept: "application/json" } }
        );
      if (!pageRes.ok) {
        continue;
      }

      const page = (await pageRes.json()) as ConfluencePageV2;
      const rawAdf = page.body?.atlas_doc_format?.value;
      if (!rawAdf) {
        continue;
      }

      const doc = JSON.parse(rawAdf) as AdfNode;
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
          pageId: page.id ?? pageId,
          title: page.title ?? "Confluence Policy",
          url: page._links?.webui,
          version: page.version?.number
        });
      }
    } catch {
      continue;
    }
  }

  if (parsedLanes.length > 0 && tariffOverrides.size > 0) {
    parsedLanes = applyTariffOverrides(parsedLanes, tariffOverrides);
  }

  return {
    lanes: parsedLanes,
    slaRules: parsedSlaRules,
    citations
  };
}

export async function loadForgeDisruptionContext(
  cloudId: string,
  issueKey: string
): Promise<ForgeDisruptionContext> {
  const sample = getRotterdamSampleScenario();
  const notes: string[] = [];

  const issueRes = await api
    .asUser()
    .requestJira(
      route`/rest/api/3/issue/${issueKey}?fields=summary,description,issuelinks,project,assignee`,
      { headers: { Accept: "application/json" } }
    );

  if (!issueRes.ok) {
    const kvsPolicies = await getKvsPolicyTables();
    return {
      disruption: {
        ...sample,
        issueKey,
        lanes: kvsPolicies?.lanes ?? sample.lanes,
        slaRules: kvsPolicies?.slaRules ?? sample.slaRules,
        citations: getKvsCitations()
      },
      projectKey: issueKey.split("-")[0] ?? "CP",
      contextSource: "KVS_FALLBACK",
      policySource: "KVS_FALLBACK",
      badgeTone: "moved",
      badgeLabel: "Context: KVS Sandbox Fallback",
      graphNodesTraversed: sample.dependencies.length,
      notes: [`Jira lookup for ${issueKey} returned HTTP ${issueRes.status}.`]
    };
  }

  const issue = (await issueRes.json()) as JiraIssueResponse;
  const projectKey = issue.fields?.project?.key ?? issueKey.split("-")[0] ?? "CP";
  const summary = issue.fields?.summary ?? "";
  const descriptionText = extractPlainTextFromAdf(issue.fields?.description);
  const parsed = parseDisruptionText(summary, descriptionText);

  const twg = issue.id
    ? await fetchIssueGraphContext(cloudId, issue.id)
    : {
        ok: false,
        status: "UNAVAILABLE" as const,
        linkedPageIds: [],
        linkedIssueIds: [],
        nodesTraversed: 0,
        warnings: ["Issue ID unavailable for Teamwork Graph query."]
      };

  const linkedKeys = new Set<string>();
  for (const link of issue.fields?.issuelinks ?? []) {
    const targetKey = link.outwardIssue?.key ?? link.inwardIssue?.key;
    if (targetKey && targetKey !== issueKey) {
      linkedKeys.add(targetKey);
    }
  }

  const dependencies: DownstreamDependency[] = [];
  let depIndex = 0;
  for (const linkedKey of linkedKeys) {
    try {
      const depRes = await api
        .asUser()
        .requestJira(
          route`/rest/api/3/issue/${linkedKey}?fields=summary,description,assignee`,
          { headers: { Accept: "application/json" } }
        );
      if (!depRes.ok) {
        continue;
      }
      const depIssue = (await depRes.json()) as JiraIssueResponse;
      dependencies.push(
        parseDependencyIssue(
          linkedKey,
          depIssue.fields?.summary ?? linkedKey,
          extractPlainTextFromAdf(depIssue.fields?.description),
          depIssue.fields?.assignee?.accountId ?? "",
          depIssue.fields?.assignee?.displayName ?? "Operations Owner",
          depIndex
        )
      );
      depIndex += 1;
    } catch {
      continue;
    }
  }

  const confluencePolicies = await loadConfluencePolicyPages(twg.linkedPageIds);
  const kvsPolicies = await getKvsPolicyTables();

  const hasConfluencePolicies =
    confluencePolicies.lanes.length > 0 || confluencePolicies.slaRules.length > 0;

  const lanes =
    confluencePolicies.lanes.length > 0
      ? confluencePolicies.lanes
      : kvsPolicies?.lanes ?? getDefaultCarrierLanes(parsed.delayDays);
  const slaRules =
    confluencePolicies.slaRules.length > 0
      ? confluencePolicies.slaRules
      : kvsPolicies?.slaRules ?? getDefaultSlaRules();
  const citations =
    confluencePolicies.citations.length > 0
      ? confluencePolicies.citations
      : getKvsCitations();

  const policySource = hasConfluencePolicies ? "CONFLUENCE" : "KVS_FALLBACK";
  if (!hasConfluencePolicies) {
    notes.push("Using editable Forge KVS policy tables (Confluence pages not found or Confluence not connected).");
  }

  const twgLive = twg.ok && twg.nodesTraversed > 0;
  const contextSource = twgLive ? "TEAMWORK_GRAPH" : "JIRA_CONFLUENCE_REST";

  if (!twgLive && twg.warnings.length > 0) {
    notes.push(...twg.warnings);
  }
  if (!twgLive) {
    notes.push("Partial context loaded via Jira/Confluence REST fallback.");
  }

  const badgeTone = twgLive ? "success" : "moved";
  const badgeLabel =
    twgLive && twg.status === "LIVE"
      ? "Context: Teamwork Graph (Live)"
      : twgLive
        ? "Context: Teamwork Graph (Partial)"
        : "Context: Jira/Confluence REST Fallback";

  return {
    disruption: {
      issueKey: issue.key ?? issueKey,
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
    projectKey,
    contextSource,
    policySource,
    badgeTone,
    badgeLabel,
    graphNodesTraversed: twg.nodesTraversed + dependencies.length + citations.length,
    notes
  };
}
