import api, { route } from "@forge/api";
import type { AdfNode } from "@cargopivot/solver";
import {
  clearDemoSeedState,
  clearLockedDecision,
  getDemoSeedState,
  saveDemoSeedState,
  seedDefaultKvsPolicies,
  type DemoSeedState
} from "../context/policyStore";

interface CreateMetaResponse {
  issueTypes?: Array<{ name?: string; subtask?: boolean }>;
}

interface CreatedIssueResponse {
  id?: string;
  key?: string;
}

interface ConfluenceSpacesResponse {
  results?: Array<{ id?: string; key?: string; name?: string }>;
}

interface CreatedConfluencePageResponse {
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

function buildTableCell(text: string, isHeader: boolean): AdfNode {
  return {
    type: isHeader ? "tableHeader" : "tableCell",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text }]
      }
    ]
  };
}

function buildPolicyPageAdf(
  intro: string,
  headers: string[],
  rows: string[][]
): Record<string, unknown> {
  return {
    type: "doc",
    version: 1,
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: intro }]
      },
      {
        type: "table",
        attrs: { isNumberColumnEnabled: false, layout: "default" },
        content: [
          {
            type: "tableRow",
            content: headers.map((h) => buildTableCell(h, true))
          },
          ...rows.map((r) => ({
            type: "tableRow",
            content: r.map((cell) => buildTableCell(cell, false))
          }))
        ]
      }
    ]
  };
}

async function resolveStandardIssueType(projectKey: string): Promise<string> {
  try {
    const res = await api
      .asUser()
      .requestJira(
        route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes`,
        { headers: { Accept: "application/json" } }
      );
    if (!res.ok) {
      return "Task";
    }
    const json = (await res.json()) as CreateMetaResponse;
    const preferred = json.issueTypes?.find(
      (t) => !t.subtask && t.name?.toLowerCase() === "task"
    );
    const fallback = json.issueTypes?.find((t) => !t.subtask && Boolean(t.name));
    return preferred?.name ?? fallback?.name ?? "Task";
  } catch {
    return "Task";
  }
}

async function createJiraIssue(params: {
  projectKey: string;
  issueTypeName: string;
  summary: string;
  descriptionParagraphs: string[];
  labels: string[];
}): Promise<string> {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      fields: {
        project: { key: params.projectKey },
        issuetype: { name: params.issueTypeName },
        summary: params.summary,
        description: buildParagraphAdf(params.descriptionParagraphs),
        labels: params.labels
      }
    })
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Failed to create Jira issue (${res.status}): ${errText.slice(0, 160)}`);
  }

  const json = (await res.json()) as CreatedIssueResponse;
  if (!json.key) {
    throw new Error("Jira did not return a created issue key");
  }
  return json.key;
}

async function linkJiraIssues(
  disruptionKey: string,
  downstreamKey: string
): Promise<void> {
  const linkTypes = ["Blocks", "Relates"];
  for (const linkName of linkTypes) {
    const res = await api.asUser().requestJira(route`/rest/api/3/issueLink`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        type: { name: linkName },
        inwardIssue: { key: disruptionKey },
        outwardIssue: { key: downstreamKey }
      })
    });
    if (res.ok) {
      return;
    }
  }
}

async function seedConfluencePolicyPages(
  disruptionKey: string
): Promise<string[]> {
  try {
    const spacesRes = await api
      .asUser()
      .requestConfluence(route`/wiki/api/v2/spaces?limit=5`, {
        headers: { Accept: "application/json" }
      });
    if (!spacesRes.ok) {
      return [];
    }

    const spacesJson = (await spacesRes.json()) as ConfluenceSpacesResponse;
    const spaceId = spacesJson.results?.[0]?.id;
    if (!spaceId) {
      return [];
    }

    const runTag = new Date().toISOString().slice(11, 19).replace(/:/g, "");
    const pageSpecs = [
      {
        title: `EU-Asia Carrier Rate Card (${runTag})`,
        adf: buildPolicyPageAdf(
          "Live carrier rates parsed by CargoPivot. Edit any dollar value and re-run CargoPivot to see deterministic Pareto rerouting recalculate.",
          [
            "Lane ID",
            "Lane Name",
            "Mode",
            "Transit Days",
            "Base Fee",
            "Per Unit",
            "Tariff Delta",
            "Capacity"
          ],
          [
            ["hold-rotterdam", "Hold at Rotterdam Customs", "HOLD", "9", "$0", "$0", "0%", "1000"],
            ["antwerp-rail", "Divert via Antwerp + Freight Rail", "SEA_ALT_PORT_RAIL", "6", "$1,150", "$15", "0%", "200"],
            ["air-express", "Emergency Air Freight (AMS/FRA)", "AIR", "3", "$1,800", "$220", "0%", "120"]
          ]
        )
      },
      {
        title: `Customer SLA Penalty Schedule (${runTag})`,
        adf: buildPolicyPageAdf(
          "Contractual liquidated damages per SLA tier used by CargoPivot.",
          ["SLA Tier", "Min Days", "Max Days", "Flat Penalty", "Per Day"],
          [
            ["OEM-CRITICAL", "1", "2", "$3,000", "$0"],
            ["OEM-CRITICAL", "3", "5", "$10,000", "$0"],
            ["OEM-CRITICAL", "6", "999", "$18,000", "$0"],
            ["OEM-STANDARD", "1", "2", "$3,000", "$0"],
            ["OEM-STANDARD", "3", "999", "$7,500", "$0"]
          ]
        )
      },
      {
        title: `Rotterdam/Antwerp Customs & Tariff Rules (${runTag})`,
        adf: buildPolicyPageAdf(
          "Active customs tariff deltas applied per reroute lane.",
          ["Lane ID", "Tariff Delta"],
          [
            ["hold-rotterdam", "0%"],
            ["antwerp-rail", "0%"],
            ["air-express", "0%"]
          ]
        )
      }
    ];

    const createdIds: string[] = [];
    for (const spec of pageSpecs) {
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
            title: spec.title,
            body: {
              representation: "atlas_doc_format",
              value: JSON.stringify(spec.adf)
            }
          })
        });

      if (!createRes.ok) {
        continue;
      }

      const pageJson = (await createRes.json()) as CreatedConfluencePageResponse;
      if (pageJson.id) {
        createdIds.push(pageJson.id);
        const pageUrl =
          pageJson._links?.base && pageJson._links?.webui
            ? `${pageJson._links.base}${pageJson._links.webui}`
            : undefined;
        if (pageUrl) {
          await api
            .asUser()
            .requestJira(route`/rest/api/3/issue/${disruptionKey}/remotelink`, {
              method: "POST",
              headers: {
                Accept: "application/json",
                "Content-Type": "application/json"
              },
              body: JSON.stringify({
                object: {
                  url: pageUrl,
                  title: spec.title
                }
              })
            });
        }
      }
    }

    return createdIds;
  } catch {
    return [];
  }
}

export type DemoScenarioId = "rotterdam" | "tradeoff";

interface ScenarioSpec {
  id: DemoScenarioId;
  label: string;
  disruptionSummary: string;
  disruptionDescription: string[];
  dependencies: Array<{
    summary: string;
    description: string[];
  }>;
}

const SCENARIO_SPECS: Record<DemoScenarioId, ScenarioSpec> = {
  rotterdam: {
    id: "rotterdam",
    label: "Rotterdam Split-Route Win (MSKU-4920)",
    disruptionSummary:
      "Container MSKU-4920 held pre-loading at Rotterdam Consolidation Hub — 120 brake-controller units delayed 9 days",
    disruptionDescription: [
      "Origin: Shanghai (CNSHA)",
      "Blocked Port: Rotterdam (NLRTM)",
      "Unit Value: $250",
      "Cargo: 120 brake-controller units delayed 9 days at the Rotterdam consolidation hub prior to feeder vessel loading (customs inspection backlog; cargo remains splittable before stowage).",
      "Assign this ticket to @CargoPivot or click Run Reroute Analysis in the CargoPivot Reroute Console."
    ],
    dependencies: [
      {
        summary: "Factory Line 2 Brake Assembly — 30 units due Day +4",
        description: [
          "Required: 30 units",
          "Due in 4 days",
          "Downtime: $4,000 per day",
          "SLA Tier: OEM-CRITICAL"
        ]
      },
      {
        summary: "OEM Batch Delivery — 90 units due Day +7",
        description: [
          "Required: 90 units",
          "Due in 7 days",
          "Downtime: $1,500 per day",
          "SLA Tier: OEM-STANDARD"
        ]
      }
    ]
  },
  tradeoff: {
    id: "tradeoff",
    label: "Cost vs. Delay Pareto Trade-Off (CMAU-7812)",
    disruptionSummary:
      "Container CMAU-7812 held pre-loading at Rotterdam Consolidation Hub — 100 units delayed 9 days",
    disruptionDescription: [
      "Origin: Shenzhen (CNSZX)",
      "Blocked Port: Rotterdam (NLRTM)",
      "Unit Value: $320",
      "Cargo: 100 units (EV power inverters) delayed 9 days at the Rotterdam consolidation hub prior to feeder loading due to customs documentation audit.",
      "Assign this ticket to @CargoPivot or click Run Reroute Analysis to compare cheapest total cost (+2d slip) vs. zero-delay air split."
    ],
    dependencies: [
      {
        summary: "EV Inverter Line 1 Assembly — 50 units due Day +4",
        description: [
          "Required: 50 units",
          "Due in 4 days",
          "Downtime: $2,500 per day",
          "SLA Tier: OEM-CRITICAL"
        ]
      },
      {
        summary: "EU Distribution Hub Restock — 50 units due Day +7",
        description: [
          "Required: 50 units",
          "Due in 7 days",
          "Downtime: $1,000 per day",
          "SLA Tier: OEM-STANDARD"
        ]
      }
    ]
  }
};

export async function seedDemoScenarioByType(
  projectKey: string,
  scenario: DemoScenarioId = "rotterdam"
): Promise<DemoSeedState> {
  const spec = SCENARIO_SPECS[scenario] ?? SCENARIO_SPECS.rotterdam;
  const issueTypeName = await resolveStandardIssueType(projectKey);
  const existing = await getDemoSeedState();

  const disruptionKey = await createJiraIssue({
    projectKey,
    issueTypeName,
    summary: spec.disruptionSummary,
    descriptionParagraphs: spec.disruptionDescription,
    labels: ["cargopivot-demo", "freight-disruption", `scenario-${spec.id}`]
  });

  const dependencyKeys: string[] = [];
  for (const dep of spec.dependencies) {
    const depKey = await createJiraIssue({
      projectKey,
      issueTypeName,
      summary: dep.summary,
      descriptionParagraphs: dep.description,
      labels: ["cargopivot-demo", "downstream-dependency", `scenario-${spec.id}`]
    });
    dependencyKeys.push(depKey);
    await linkJiraIssues(disruptionKey, depKey);
  }

  await seedDefaultKvsPolicies(9);
  const confluencePageIds = await seedConfluencePolicyPages(disruptionKey);

  const priorKeys = existing
    ? (existing.allSeededIssueKeys ?? [
        existing.disruptionIssueKey,
        ...existing.dependencyIssueKeys
      ])
    : [];
  const allSeededIssueKeys = Array.from(
    new Set([...priorKeys, disruptionKey, ...dependencyKeys])
  );

  const state: DemoSeedState = {
    seeded: true,
    projectKey,
    disruptionIssueKey: disruptionKey,
    dependencyIssueKeys: dependencyKeys,
    confluencePageIds,
    policyStorage: confluencePageIds.length > 0 ? "CONFLUENCE" : "KVS_FALLBACK",
    seededAt: new Date().toISOString(),
    scenarioLabel: spec.label,
    allSeededIssueKeys
  };

  await saveDemoSeedState(state);
  return state;
}

export async function seedRotterdamScenario(
  projectKey: string
): Promise<DemoSeedState> {
  return seedDemoScenarioByType(projectKey, "rotterdam");
}

export async function resetRotterdamScenario(): Promise<{
  cleared: boolean;
  deletedIssueKeys: string[];
}> {
  const existing = await getDemoSeedState();
  const deletedIssueKeys: string[] = [];

  if (existing) {
    const allKeys = Array.from(
      new Set(
        existing.allSeededIssueKeys ?? [
          existing.disruptionIssueKey,
          ...existing.dependencyIssueKeys
        ]
      )
    );
    for (const key of allKeys) {
      await clearLockedDecision(key);
      try {
        const res = await api
          .asUser()
          .requestJira(route`/rest/api/3/issue/${key}?deleteSubtasks=true`, {
            method: "DELETE",
            headers: { Accept: "application/json" }
          });
        if (res.ok) {
          deletedIssueKeys.push(key);
        }
      } catch {
        continue;
      }
    }
  }

  await clearDemoSeedState();
  return {
    cleared: true,
    deletedIssueKeys
  };
}
