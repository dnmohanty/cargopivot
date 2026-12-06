import api, { route } from "@forge/api";
import {
  formatUsdCents,
  type DisruptionInput,
  type ReroutePlan
} from "@cargopivot/solver";
import {
  getLockedDecision,
  saveLockedDecision,
  type LockedDecisionRecord
} from "../context/policyStore";

export interface ExecutorHttpResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

export interface ForgeExecutorDeps {
  searchExistingByLabel(label: string): Promise<Array<{ key: string; summary: string }>>;
  resolveIssueType(projectKey: string): Promise<{ name: string; isSubtask: boolean }>;
  createIssue(fields: Record<string, unknown>): Promise<{ key: string } | null>;
  linkIssues(parentKey: string, childKey: string): Promise<void>;
  postComment(issueKey: string, adfBody: Record<string, unknown>): Promise<boolean>;
  createConfluenceDeviation(params: {
    title: string;
    adfValue: string;
  }): Promise<{
    status: "CREATED" | "SKIPPED_NO_CONFLUENCE" | "SKIPPED_ERROR";
    page?: { id: string; title: string; url?: string };
  }>;
  addRemoteLink(issueKey: string, title: string, url: string): Promise<void>;
  readLockedDecision(issueKey: string): Promise<LockedDecisionRecord | null>;
  writeLockedDecision(record: LockedDecisionRecord): Promise<void>;
}

export interface ForgeExecutionResult {
  reusedExisting: boolean;
  confluenceStatus: "CREATED" | "REUSED" | "SKIPPED_NO_CONFLUENCE" | "SKIPPED_ERROR";
  jiraCommentPosted: boolean;
  lockedDecision: LockedDecisionRecord;
}

interface SearchJqlResponse {
  issues?: Array<{ key?: string; fields?: { summary?: string } }>;
}

interface CreateMetaResponse {
  issueTypes?: Array<{ name?: string; subtask?: boolean }>;
}

interface SpacesResponse {
  results?: Array<{ id?: string }>;
}

interface CreatedPageResponse {
  id?: string;
  title?: string;
  _links?: { base?: string; webui?: string };
}

function buildParagraphAdf(paragraphs: string[]): Record<string, unknown> {
  return {
    type: "doc",
    version: 1,
    content: paragraphs.map((text) => ({
      type: "paragraph",
      content: [{ type: "text", text }]
    }))
  };
}

function createDefaultExecutorDeps(): ForgeExecutorDeps {
  return {
    async searchExistingByLabel(label) {
      const jql = `labels = "${label}"`;
      const res = await api
        .asUser()
        .requestJira(
          route`/rest/api/3/search/jql?jql=${jql}&fields=summary&maxResults=10`,
          { headers: { Accept: "application/json" } }
        );
      if (!res.ok) {
        return [];
      }
      const json = (await res.json()) as SearchJqlResponse;
      return (json.issues ?? [])
        .filter((item): item is { key: string; fields?: { summary?: string } } => Boolean(item.key))
        .map((item) => ({
          key: item.key,
          summary: item.fields?.summary ?? item.key
        }));
    },

    async resolveIssueType(projectKey) {
      try {
        const res = await api
          .asUser()
          .requestJira(
            route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes`,
            { headers: { Accept: "application/json" } }
          );
        if (!res.ok) {
          return { name: "Task", isSubtask: false };
        }
        const json = (await res.json()) as CreateMetaResponse;
        const subtask = json.issueTypes?.find((t) => t.subtask === true && Boolean(t.name));
        if (subtask?.name) {
          return { name: subtask.name, isSubtask: true };
        }
        const task = json.issueTypes?.find((t) => !t.subtask && t.name?.toLowerCase() === "task");
        const fallback = json.issueTypes?.find((t) => !t.subtask && Boolean(t.name));
        return {
          name: task?.name ?? fallback?.name ?? "Task",
          isSubtask: false
        };
      } catch {
        return { name: "Task", isSubtask: false };
      }
    },

    async createIssue(fields) {
      const res = await api.asUser().requestJira(route`/rest/api/3/issue`, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ fields })
      });
      if (!res.ok) {
        return null;
      }
      const json = (await res.json()) as { key?: string };
      return json.key ? { key: json.key } : null;
    },

    async linkIssues(parentKey, childKey) {
      await api.asUser().requestJira(route`/rest/api/3/issueLink`, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          type: { name: "Relates" },
          inwardIssue: { key: parentKey },
          outwardIssue: { key: childKey }
        })
      });
    },

    async postComment(issueKey, adfBody) {
      const res = await api
        .asUser()
        .requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ body: adfBody })
        });
      return res.ok;
    },

    async createConfluenceDeviation(params) {
      try {
        const spacesRes = await api
          .asUser()
          .requestConfluence(route`/wiki/api/v2/spaces?limit=5`, {
            headers: { Accept: "application/json" }
          });
        if (!spacesRes.ok) {
          return { status: "SKIPPED_NO_CONFLUENCE" };
        }
        const spacesJson = (await spacesRes.json()) as SpacesResponse;
        const spaceId = spacesJson.results?.[0]?.id;
        if (!spaceId) {
          return { status: "SKIPPED_NO_CONFLUENCE" };
        }

        const createRes = await api
          .asUser()
          .requestConfluence(route`/wiki/api/v2/pages`, {
            method: "POST",
            headers: {
              Accept: "application/json",
              "Content-Type": "application/json"
            },
            body: JSON.stringify({
              spaceId,
              status: "current",
              title: params.title,
              body: {
                representation: "atlas_doc_format",
                value: params.adfValue
              }
            })
          });

        if (!createRes.ok) {
          return { status: "SKIPPED_ERROR" };
        }

        const pageJson = (await createRes.json()) as CreatedPageResponse;
        const pageUrl =
          pageJson._links?.base && pageJson._links?.webui
            ? `${pageJson._links.base}${pageJson._links.webui}`
            : undefined;

        return {
          status: "CREATED",
          page: {
            id: pageJson.id ?? "unknown",
            title: pageJson.title ?? params.title,
            url: pageUrl
          }
        };
      } catch {
        return { status: "SKIPPED_NO_CONFLUENCE" };
      }
    },

    async addRemoteLink(issueKey, title, url) {
      try {
        await api
          .asUser()
          .requestJira(route`/rest/api/3/issue/${issueKey}/remotelink`, {
            method: "POST",
            headers: {
              Accept: "application/json",
              "Content-Type": "application/json"
            },
            body: JSON.stringify({
              object: { url, title }
            })
          });
      } catch {
        return;
      }
    },

    readLockedDecision: getLockedDecision,
    writeLockedDecision: saveLockedDecision
  };
}

export async function executeForgeRecoveryPlan(
  params: {
    issueKey: string;
    projectKey: string;
    accountId: string;
    disruption: DisruptionInput;
    plan: ReroutePlan;
  },
  deps: ForgeExecutorDeps = createDefaultExecutorDeps()
): Promise<ForgeExecutionResult> {
  const idempotencyKey = `cargopivot-exec-${params.plan.decisionHash.slice(0, 12)}`;

  const existingLock = await deps.readLockedDecision(params.issueKey);
  if (existingLock && existingLock.decisionHash === params.plan.decisionHash) {
    return {
      reusedExisting: true,
      confluenceStatus: "REUSED",
      jiraCommentPosted: true,
      lockedDecision: existingLock
    };
  }

  const existingIssues = await deps.searchExistingByLabel(idempotencyKey);
  if (existingIssues.length > 0) {
    const recoveredLock: LockedDecisionRecord = {
      issueKey: params.issueKey,
      optionLabel: params.plan.optionLabel ?? "A",
      planId: params.plan.id,
      planTitle: params.plan.title,
      decisionHash: params.plan.decisionHash,
      idempotencyKey,
      cashOutlayCents: params.plan.cashOutlayCents,
      totalExposureCents: params.plan.totalExposureCents,
      netSavingsVsHoldCents: params.plan.netSavingsVsHoldCents,
      createdSubtasks: existingIssues,
      approvedAt: new Date().toISOString(),
      approvedByAccountId: params.accountId
    };
    await deps.writeLockedDecision(recoveredLock);
    return {
      reusedExisting: true,
      confluenceStatus: "REUSED",
      jiraCommentPosted: true,
      lockedDecision: recoveredLock
    };
  }

  const resolvedType = await deps.resolveIssueType(params.projectKey);
  const legSummary = params.plan.legs
    .map((leg) => `${leg.units}u via ${leg.laneName} (Day +${leg.arrivalDay})`)
    .join(" + ");
  const depKeys = params.disruption.dependencies.map((d) => d.issueKey).join(", ");

  const taskSpecs = [
    {
      summary: `[CargoPivot] Execute Carrier Booking — ${params.plan.title}`,
      description: `Container ${params.disruption.containerId}. Legs: ${legSummary}. Cash Outlay: ${formatUsdCents(params.plan.cashOutlayCents)}. Decision Hash: ${params.plan.decisionHash}.`
    },
    {
      summary: `[CargoPivot] File Customs Manifest Amendment — ${params.disruption.containerId}`,
      description: `Blocked Port: ${params.disruption.blockedPort}. Split/Divert Allocation: ${legSummary}. Tariff Delta: ${formatUsdCents(params.plan.tariffDeltaCents)}. Decision Hash: ${params.plan.decisionHash}.`
    },
    {
      summary: `[CargoPivot] Dispatch Revised Factory & OEM ETA Notice — ${params.disruption.containerId}`,
      description: `Downstream Dependencies: ${depKeys}. Max Delay: ${params.plan.maxLateDays} days. Net Savings vs Hold: ${formatUsdCents(params.plan.netSavingsVsHoldCents)}. Decision Hash: ${params.plan.decisionHash}.`
    }
  ];

  const createdSubtasks: Array<{ key: string; summary: string }> = [];

  for (const spec of taskSpecs) {
    const fields: Record<string, unknown> = {
      project: { key: params.projectKey },
      issuetype: { name: resolvedType.name },
      summary: spec.summary,
      description: buildParagraphAdf([spec.description]),
      labels: ["cargopivot-recovery", idempotencyKey]
    };
    if (resolvedType.isSubtask) {
      fields.parent = { key: params.issueKey };
    }

    const created = await deps.createIssue(fields);
    if (created?.key) {
      createdSubtasks.push({ key: created.key, summary: spec.summary });
      if (!resolvedType.isSubtask) {
        await deps.linkIssues(params.issueKey, created.key);
      }
    }
  }

  const jiraCommentPosted = await deps.postComment(
    params.issueKey,
    buildParagraphAdf([
      `CargoPivot Reroute Approved & Executed — Option ${params.plan.optionLabel ?? "A"}`,
      `Approved Strategy: ${params.plan.title}`,
      `Direct Cash Outlay: ${formatUsdCents(params.plan.cashOutlayCents)} | SLA + Downtime: ${formatUsdCents(params.plan.slaPenaltyCents + params.plan.downtimeCostCents)} | Total Exposure: ${formatUsdCents(params.plan.totalExposureCents)}`,
      `Net Savings vs Hold Baseline: ${formatUsdCents(params.plan.netSavingsVsHoldCents)}`,
      `Created Recovery Work Items: ${createdSubtasks.map((s) => s.key).join(", ") || "None"}`,
      `Immutable SHA-256 Decision Hash: ${params.plan.decisionHash}`
    ])
  );

  const deviationTitle = `Freight Deviation Record — ${params.disruption.containerId} (${params.issueKey}) [${params.plan.decisionHash.slice(0, 8)}]`;
  const deviationAdf = JSON.stringify(
    buildParagraphAdf([
      "CargoPivot Approved Freight Deviation & Cost Approval Record",
      `Jira Disruption Issue: ${params.issueKey} | Container: ${params.disruption.containerId}`,
      `Approved Plan: Option ${params.plan.optionLabel ?? "A"} — ${params.plan.title}`,
      `Legs: ${legSummary}`,
      `Direct Cash Outlay: ${formatUsdCents(params.plan.cashOutlayCents)} | Total Exposure: ${formatUsdCents(params.plan.totalExposureCents)} | Net Savings vs Hold: ${formatUsdCents(params.plan.netSavingsVsHoldCents)}`,
      `Recovery Subtasks: ${createdSubtasks.map((s) => `${s.key} (${s.summary})`).join("; ") || "None"}`,
      `Immutable SHA-256 Decision Hash: ${params.plan.decisionHash}`
    ])
  );

  const confluenceOutcome = await deps.createConfluenceDeviation({
    title: deviationTitle,
    adfValue: deviationAdf
  });

  if (confluenceOutcome.page?.url) {
    await deps.addRemoteLink(
      params.issueKey,
      confluenceOutcome.page.title,
      confluenceOutcome.page.url
    );
  }

  const lockedDecision: LockedDecisionRecord = {
    issueKey: params.issueKey,
    optionLabel: params.plan.optionLabel ?? "A",
    planId: params.plan.id,
    planTitle: params.plan.title,
    decisionHash: params.plan.decisionHash,
    idempotencyKey,
    cashOutlayCents: params.plan.cashOutlayCents,
    totalExposureCents: params.plan.totalExposureCents,
    netSavingsVsHoldCents: params.plan.netSavingsVsHoldCents,
    createdSubtasks,
    confluencePage: confluenceOutcome.page,
    approvedAt: new Date().toISOString(),
    approvedByAccountId: params.accountId
  };

  await deps.writeLockedDecision(lockedDecision);

  return {
    reusedExisting: false,
    confluenceStatus: confluenceOutcome.status,
    jiraCommentPosted,
    lockedDecision
  };
}
