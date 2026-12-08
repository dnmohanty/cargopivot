import { kvs } from "@forge/kvs";
import {
  getDefaultCarrierLanes,
  getDefaultCitations,
  getDefaultSlaRules,
  type CarrierLane,
  type PolicyCitation,
  type SlaRule
} from "@cargopivot/solver";

export interface KvsPolicyTables {
  lanes: CarrierLane[];
  slaRules: SlaRule[];
  updatedAt: string;
}

export interface DemoSeedState {
  seeded: boolean;
  projectKey: string;
  disruptionIssueKey: string;
  dependencyIssueKeys: string[];
  confluencePageIds: string[];
  policyStorage: "CONFLUENCE" | "KVS_FALLBACK";
  seededAt: string;
  scenarioLabel?: string;
  allSeededIssueKeys?: string[];
}

export interface LockedDecisionRecord {
  issueKey: string;
  optionLabel: string;
  planId: string;
  planTitle: string;
  decisionHash: string;
  idempotencyKey: string;
  cashOutlayCents: number;
  totalExposureCents: number;
  netSavingsVsHoldCents: number;
  createdSubtasks: Array<{ key: string; summary: string }>;
  confluencePage?: { id: string; title: string; url?: string };
  approvedAt: string;
  approvedByAccountId: string;
}

const KEY_POLICIES = "cargopivot:policies:v1";
const KEY_DEMO_SEED = "cargopivot:demo-seed:v1";

function decisionKey(issueKey: string): string {
  return `cargopivot:decision:${issueKey.toUpperCase()}`;
}

export async function getKvsPolicyTables(): Promise<KvsPolicyTables | null> {
  const stored = await kvs.get<KvsPolicyTables>(KEY_POLICIES);
  return stored ?? null;
}

export async function saveKvsPolicyTables(
  lanes: CarrierLane[],
  slaRules: SlaRule[]
): Promise<KvsPolicyTables> {
  const payload: KvsPolicyTables = {
    lanes,
    slaRules,
    updatedAt: new Date().toISOString()
  };
  await kvs.set(KEY_POLICIES, payload);
  return payload;
}

export async function seedDefaultKvsPolicies(delayDays = 9): Promise<KvsPolicyTables> {
  return saveKvsPolicyTables(
    getDefaultCarrierLanes(delayDays),
    getDefaultSlaRules()
  );
}

export async function updateKvsLanePerUnitCents(
  laneId: string,
  newPerUnitCents: number
): Promise<KvsPolicyTables> {
  const existing = (await getKvsPolicyTables()) ?? (await seedDefaultKvsPolicies());
  const updatedLanes = existing.lanes.map((lane) =>
    lane.id === laneId ? { ...lane, perUnitCents: newPerUnitCents } : lane
  );
  return saveKvsPolicyTables(updatedLanes, existing.slaRules);
}

export function getKvsCitations(): PolicyCitation[] {
  return getDefaultCitations();
}

export async function getDemoSeedState(): Promise<DemoSeedState | null> {
  const stored = await kvs.get<DemoSeedState>(KEY_DEMO_SEED);
  return stored ?? null;
}

export async function saveDemoSeedState(state: DemoSeedState): Promise<void> {
  await kvs.set(KEY_DEMO_SEED, state);
}

export async function clearDemoSeedState(): Promise<void> {
  await kvs.delete(KEY_DEMO_SEED);
  await kvs.delete(KEY_POLICIES);
}

export async function getLockedDecision(
  issueKey: string
): Promise<LockedDecisionRecord | null> {
  const stored = await kvs.get<LockedDecisionRecord>(decisionKey(issueKey));
  return stored ?? null;
}

export async function saveLockedDecision(
  record: LockedDecisionRecord
): Promise<void> {
  await kvs.set(decisionKey(record.issueKey), record);
}

export async function clearLockedDecision(issueKey: string): Promise<void> {
  await kvs.delete(decisionKey(issueKey));
}
