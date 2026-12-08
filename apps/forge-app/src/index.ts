import Resolver from "@forge/resolver";
import { solveReroutePlans } from "@cargopivot/solver";
import { executeForgeRecoveryPlan } from "./actions/executor";
import {
  resetRotterdamScenario,
  seedDemoScenarioByType,
  type DemoScenarioId
} from "./actions/seeder";
import {
  clearLockedDecision,
  getDemoSeedState,
  getKvsPolicyTables,
  getLockedDecision,
  updateKvsLanePerUnitCents
} from "./context/policyStore";
import { loadForgeDisruptionContext } from "./context/restFallback";

interface ForgeResolverContext {
  cloudId?: string;
  accountId?: string;
  extension?: {
    issue?: { key?: string; id?: string };
    project?: { key?: string; id?: string };
  };
}

const resolver = new Resolver();

resolver.define("getBootstrapStatus", async () => {
  return {
    app: "CargoPivot",
    ready: true,
    phase: 5
  };
});

resolver.define("getPanelState", async (req) => {
  const ctx = (req.context ?? {}) as ForgeResolverContext;
  const issueKey = ctx.extension?.issue?.key ?? "";
  const projectKey = ctx.extension?.project?.key ?? issueKey.split("-")[0] ?? "";
  const [seedState, lockedDecision, kvsPolicies] = await Promise.all([
    getDemoSeedState(),
    issueKey ? getLockedDecision(issueKey) : Promise.resolve(null),
    getKvsPolicyTables()
  ]);

  return {
    issueKey,
    projectKey,
    seedState,
    lockedDecision,
    kvsPolicies
  };
});

resolver.define("seedDemoScenario", async (req) => {
  const ctx = (req.context ?? {}) as ForgeResolverContext;
  const payload = (req.payload ?? {}) as {
    projectKey?: string;
    scenario?: DemoScenarioId;
  };
  const projectKey =
    payload.projectKey ??
    ctx.extension?.project?.key ??
    ctx.extension?.issue?.key?.split("-")[0] ??
    "";

  if (!projectKey) {
    throw new Error("Could not determine Jira project key for demo seeding");
  }

  const scenario: DemoScenarioId =
    payload.scenario === "tradeoff" ? "tradeoff" : "rotterdam";
  return seedDemoScenarioByType(projectKey, scenario);
});

resolver.define("resetDemoScenario", async () => {
  return resetRotterdamScenario();
});

resolver.define("analyzeCurrentIssue", async (req) => {
  const ctx = (req.context ?? {}) as ForgeResolverContext;
  const payload = (req.payload ?? {}) as { issueKey?: string };
  const cloudId = ctx.cloudId ?? "";
  const issueKey = payload.issueKey ?? ctx.extension?.issue?.key ?? "CP-101";

  const loaded = await loadForgeDisruptionContext(cloudId, issueKey);
  const solved = solveReroutePlans(loaded.disruption);
  const lockedDecision = await getLockedDecision(issueKey);

  return {
    context: loaded,
    solved,
    lockedDecision
  };
});

resolver.define("approveAndExecutePlan", async (req) => {
  const ctx = (req.context ?? {}) as ForgeResolverContext;
  const payload = (req.payload ?? {}) as {
    issueKey?: string;
    planId?: string;
  };
  const cloudId = ctx.cloudId ?? "";
  const accountId = ctx.accountId ?? "unknown-user";
  const issueKey = payload.issueKey ?? ctx.extension?.issue?.key ?? "";

  if (!issueKey || !payload.planId) {
    throw new Error("issueKey and planId are required for approval execution");
  }

  const loaded = await loadForgeDisruptionContext(cloudId, issueKey);
  const solved = solveReroutePlans(loaded.disruption);
  const selectedPlan = solved.topOptions.find((opt) => opt.id === payload.planId);

  if (!selectedPlan) {
    throw new Error("Requested plan is no longer in the live Pareto frontier; please re-run analysis");
  }

  const execution = await executeForgeRecoveryPlan({
    issueKey,
    projectKey: loaded.projectKey,
    accountId,
    disruption: loaded.disruption,
    plan: selectedPlan
  });

  return {
    context: loaded,
    solved,
    execution,
    lockedDecision: execution.lockedDecision
  };
});

resolver.define("unlockIssueDecision", async (req) => {
  const ctx = (req.context ?? {}) as ForgeResolverContext;
  const payload = (req.payload ?? {}) as { issueKey?: string };
  const issueKey = payload.issueKey ?? ctx.extension?.issue?.key ?? "";
  if (!issueKey) {
    throw new Error("issueKey is required to unlock decision");
  }
  await clearLockedDecision(issueKey);
  return { unlocked: true, issueKey };
});

resolver.define("updateKvsLaneRate", async (req) => {
  const payload = (req.payload ?? {}) as {
    laneId?: string;
    perUnitCents?: number;
  };
  if (!payload.laneId || typeof payload.perUnitCents !== "number") {
    throw new Error("laneId and numeric perUnitCents are required");
  }
  return updateKvsLanePerUnitCents(payload.laneId, Math.round(payload.perUnitCents));
});

export const handler = resolver.getDefinitions();
