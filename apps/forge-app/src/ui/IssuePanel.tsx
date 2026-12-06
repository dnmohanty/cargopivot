import React, { useCallback, useEffect, useState } from "react";
import ForgeReconciler, {
  Button,
  DynamicTable,
  Heading,
  Inline,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Strong,
  Text
} from "@forge/react";
import { invoke } from "@forge/bridge";

interface PolicyCitation {
  sourceType: "CONFLUENCE" | "KVS_FALLBACK";
  pageId: string;
  title: string;
  url?: string;
  version?: number;
}

interface DownstreamDependency {
  issueKey: string;
  title: string;
  ownerName: string;
  unitsRequired: number;
  dueInDays: number;
  dailyDowntimeCents: number;
  slaTierId: string;
}

interface RerouteLeg {
  laneId: string;
  laneName: string;
  mode: string;
  units: number;
  arrivalDay: number;
}

interface ReroutePlan {
  id: string;
  optionLabel?: "A" | "B" | "C";
  title: string;
  strategyTag: string;
  legs: RerouteLeg[];
  cashOutlayCents: number;
  slaPenaltyCents: number;
  downtimeCostCents: number;
  totalExposureCents: number;
  netSavingsVsHoldCents: number;
  maxLateDays: number;
  decisionHash: string;
}

interface SolverResult {
  issueKey: string;
  containerId: string;
  evaluatedCandidates: number;
  prunedDominated: number;
  recommendedPlanId: string;
  topOptions: ReroutePlan[];
  citations: PolicyCitation[];
}

interface ForgeDisruptionContext {
  disruption: {
    issueKey: string;
    containerId: string;
    originPort: string;
    blockedPort: string;
    totalUnits: number;
    delayDays: number;
    dependencies: DownstreamDependency[];
  };
  projectKey: string;
  contextSource: "TEAMWORK_GRAPH" | "JIRA_CONFLUENCE_REST" | "KVS_FALLBACK";
  policySource: "CONFLUENCE" | "KVS_FALLBACK";
  badgeTone: "success" | "moved" | "default";
  badgeLabel: string;
  graphNodesTraversed: number;
  notes: string[];
}

interface DemoSeedState {
  seeded: boolean;
  projectKey: string;
  disruptionIssueKey: string;
  dependencyIssueKeys: string[];
  confluencePageIds: string[];
  policyStorage: "CONFLUENCE" | "KVS_FALLBACK";
  seededAt: string;
}

interface LockedDecisionRecord {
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
}

interface PanelStateResponse {
  issueKey: string;
  projectKey: string;
  seedState: DemoSeedState | null;
  lockedDecision: LockedDecisionRecord | null;
}

interface AnalysisResponse {
  context: ForgeDisruptionContext;
  solved: SolverResult;
  lockedDecision: LockedDecisionRecord | null;
}

interface ApprovalResponse extends AnalysisResponse {
  execution: {
    reusedExisting: boolean;
    confluenceStatus: string;
    jiraCommentPosted: boolean;
  };
}

function formatUsd(cents: number): string {
  const negative = cents < 0;
  const abs = Math.abs(Math.round(cents));
  const dollars = Math.floor(abs / 100);
  const rem = abs % 100;
  const formattedDollars = dollars.toLocaleString("en-US");
  const suffix = rem === 0 ? "" : `.${rem.toString().padStart(2, "0")}`;
  return `${negative ? "-" : ""}$${formattedDollars}${suffix}`;
}

const App = () => {
  const [panelState, setPanelState] = useState<PanelStateResponse | null>(null);
  const [analysis, setAnalysis] = useState<AnalysisResponse | null>(null);
  const [locked, setLocked] = useState<LockedDecisionRecord | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadPanel = useCallback(async () => {
    setBusyAction("init");
    setErrorMsg(null);
    try {
      const state = await invoke<PanelStateResponse>("getPanelState");
      setPanelState(state);
      setLocked(state.lockedDecision);
      if (state.issueKey) {
        const computed = await invoke<AnalysisResponse>("analyzeCurrentIssue", {
          issueKey: state.issueKey
        });
        setAnalysis(computed);
        setLocked(computed.lockedDecision);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to initialize CargoPivot panel");
    } finally {
      setBusyAction(null);
    }
  }, []);

  useEffect(() => {
    void loadPanel();
  }, [loadPanel]);

  const handleAnalyze = async () => {
    setBusyAction("analyze");
    setErrorMsg(null);
    setNotice(null);
    try {
      const computed = await invoke<AnalysisResponse>("analyzeCurrentIssue", {
        issueKey: panelState?.issueKey
      });
      setAnalysis(computed);
      setLocked(computed.lockedDecision);
      setNotice(
        `Evaluated ${computed.solved.evaluatedCandidates} plans and pruned ${computed.solved.prunedDominated} dominated routes.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Analysis failed");
    } finally {
      setBusyAction(null);
    }
  };

  const handleSeedDemo = async () => {
    setBusyAction("seed");
    setErrorMsg(null);
    setNotice(null);
    try {
      const seeded = await invoke<DemoSeedState>("seedDemoScenario", {
        projectKey: panelState?.projectKey
      });
      setPanelState((prev) =>
        prev ? { ...prev, seedState: seeded } : prev
      );
      setNotice(
        `Seeded Rotterdam Port Hold scenario! Open disruption ticket ${seeded.disruptionIssueKey} (linked to ${seeded.dependencyIssueKeys.join(", ")}) and assign to @CargoPivot or click Run Reroute Analysis.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Seeding failed");
    } finally {
      setBusyAction(null);
    }
  };

  const handleResetDemo = async () => {
    setBusyAction("reset");
    setErrorMsg(null);
    setNotice(null);
    try {
      const res = await invoke<{ cleared: boolean; deletedIssueKeys: string[] }>(
        "resetDemoScenario"
      );
      setLocked(null);
      setPanelState((prev) =>
        prev ? { ...prev, seedState: null, lockedDecision: null } : prev
      );
      setNotice(
        `Demo state reset (${res.deletedIssueKeys.length} seeded issue(s) cleaned up).`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Reset failed");
    } finally {
      setBusyAction(null);
    }
  };

  const handleApprove = async (plan: ReroutePlan) => {
    if (!panelState?.issueKey) {
      return;
    }
    setBusyAction(`approve-${plan.id}`);
    setErrorMsg(null);
    setNotice(null);
    try {
      const result = await invoke<ApprovalResponse>("approveAndExecutePlan", {
        issueKey: panelState.issueKey,
        planId: plan.id
      });
      setAnalysis(result);
      setLocked(result.lockedDecision);
      setNotice(
        result.execution.reusedExisting
          ? `Idempotency guard matched existing execution for Option ${result.lockedDecision.optionLabel} (zero duplicate subtasks created).`
          : `Executed Option ${result.lockedDecision.optionLabel}: created ${result.lockedDecision.createdSubtasks.length} recovery work item(s) and locked SHA-256 hash.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Execution failed");
    } finally {
      setBusyAction(null);
    }
  };

  const handleUnlock = async () => {
    if (!panelState?.issueKey) {
      return;
    }
    setBusyAction("unlock");
    setErrorMsg(null);
    setNotice(null);
    try {
      await invoke("unlockIssueDecision", { issueKey: panelState.issueKey });
      setLocked(null);
      setNotice("Decision lock cleared for re-simulation.");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Unlock failed");
    } finally {
      setBusyAction(null);
    }
  };

  const handleSimulateRate = async (perUnitCents: number, label: string) => {
    setBusyAction("rate");
    setErrorMsg(null);
    setNotice(null);
    try {
      await invoke("updateKvsLaneRate", {
        laneId: "air-express",
        perUnitCents
      });
      const computed = await invoke<AnalysisResponse>("analyzeCurrentIssue", {
        issueKey: panelState?.issueKey
      });
      setAnalysis(computed);
      setLocked(computed.lockedDecision);
      setNotice(`Applied ${label} and recalculated Pareto frontier live.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Rate update failed");
    } finally {
      setBusyAction(null);
    }
  };

  const isBusy = busyAction !== null;

  const dependencyRows = (analysis?.context.disruption.dependencies ?? []).map((dep) => ({
    key: dep.issueKey,
    cells: [
      { key: "key", content: <Strong>{dep.issueKey}</Strong> },
      { key: "title", content: dep.title },
      { key: "units", content: `${dep.unitsRequired}u` },
      { key: "due", content: `Day +${dep.dueInDays}` },
      { key: "tier", content: <Lozenge appearance="inprogress">{dep.slaTierId}</Lozenge> },
      { key: "downtime", content: `${formatUsd(dep.dailyDowntimeCents)}/day` }
    ]
  }));

  const optionRows = (analysis?.solved.topOptions ?? []).map((plan) => {
    const isRecommended = plan.id === analysis?.solved.recommendedPlanId;
    const riskTotal = plan.slaPenaltyCents + plan.downtimeCostCents;
    return {
      key: plan.id,
      cells: [
        {
          key: "opt",
          content: (
            <Inline space="space.050" alignBlock="center">
              <Strong>Option {plan.optionLabel ?? "-"}</Strong>
              {isRecommended ? <Lozenge appearance="success">Best</Lozenge> : null}
            </Inline>
          )
        },
        { key: "strategy", content: plan.title },
        { key: "cash", content: formatUsd(plan.cashOutlayCents) },
        { key: "risk", content: formatUsd(riskTotal) },
        { key: "exposure", content: <Strong>{formatUsd(plan.totalExposureCents)}</Strong> },
        {
          key: "delay",
          content:
            plan.maxLateDays === 0 ? (
              <Lozenge appearance="success">On Time</Lozenge>
            ) : (
              <Lozenge appearance="removed">+{plan.maxLateDays}d late</Lozenge>
            )
        },
        { key: "savings", content: <Strong>{formatUsd(plan.netSavingsVsHoldCents)}</Strong> }
      ]
    };
  });

  return (
    <Stack space="space.200">
      <Inline spread="space-between" alignBlock="center">
        <Heading as="h3">CargoPivot Reroute Console</Heading>
        <Inline space="space.100" alignBlock="center">
          {analysis ? (
            <Lozenge appearance={analysis.context.badgeTone}>
              {analysis.context.badgeLabel}
            </Lozenge>
          ) : null}
          {analysis ? (
            <Lozenge appearance={analysis.context.policySource === "CONFLUENCE" ? "success" : "default"}>
              Policy: {analysis.context.policySource === "CONFLUENCE" ? "Confluence Live" : "KVS Editable"}
            </Lozenge>
          ) : null}
        </Inline>
      </Inline>

      <Inline space="space.100">
        <Button
          appearance="primary"
          onClick={() => void handleAnalyze()}
          isDisabled={isBusy}
          isLoading={busyAction === "analyze"}
        >
          Run Reroute Analysis
        </Button>
        <Button
          appearance="default"
          onClick={() => void handleSeedDemo()}
          isDisabled={isBusy}
          isLoading={busyAction === "seed"}
        >
          Seed Rotterdam Port Hold Scenario
        </Button>
        {panelState?.seedState?.seeded ? (
          <Button
            appearance="subtle"
            onClick={() => void handleResetDemo()}
            isDisabled={isBusy}
            isLoading={busyAction === "reset"}
          >
            Reset Demo
          </Button>
        ) : null}
      </Inline>

      {busyAction === "init" ? (
        <Inline space="space.100" alignBlock="center">
          <Spinner size="small" />
          <Text>Loading disruption context and Pareto frontier...</Text>
        </Inline>
      ) : null}

      {errorMsg ? (
        <SectionMessage title="CargoPivot Error" appearance="error">
          <Text>{errorMsg}</Text>
        </SectionMessage>
      ) : null}

      {notice ? (
        <SectionMessage title="Status Update" appearance="information">
          <Text>{notice}</Text>
        </SectionMessage>
      ) : null}

      {!panelState?.seedState?.seeded ? (
        <SectionMessage title="1-Click Judge Demo Setup" appearance="discovery">
          <Text>
            Click "Seed Rotterdam Port Hold Scenario" above to automatically create a live
            disruption ticket (Container MSKU-4920, 120 units delayed 9 days), 2 linked downstream
            factory tasks, and 3 carrier/SLA policy tables. Then assign the ticket to @CargoPivot
            or click Run Reroute Analysis.
          </Text>
        </SectionMessage>
      ) : panelState.seedState.disruptionIssueKey !== panelState.issueKey ? (
        <SectionMessage title="Seeded Disruption Ticket Ready" appearance="information">
          <Text>
            Active Rotterdam scenario ticket: <Strong>{panelState.seedState.disruptionIssueKey}</Strong>{" "}
            (linked dependencies: {panelState.seedState.dependencyIssueKeys.join(", ")}). Open that
            ticket to assign @CargoPivot or approve reroute execution.
          </Text>
        </SectionMessage>
      ) : null}

      {locked ? (
        <SectionMessage title={`Approved & Locked — Option ${locked.optionLabel}`} appearance="confirmation">
          <Stack space="space.100">
            <Text>
              <Strong>Plan:</Strong> {locked.planTitle} | <Strong>Net Savings vs Hold:</Strong>{" "}
              {formatUsd(locked.netSavingsVsHoldCents)}
            </Text>
            <Text>
              <Strong>Recovery Work Items:</Strong>{" "}
              {locked.createdSubtasks.map((s) => s.key).join(", ") || "None"}
            </Text>
            <Text>
              <Strong>Confluence Deviation Record:</Strong>{" "}
              {locked.confluencePage
                ? `${locked.confluencePage.title} (ID: ${locked.confluencePage.id})`
                : "Skipped (Confluence not connected on site)"}
            </Text>
            <Text>
              <Strong>Immutable SHA-256 Decision Hash:</Strong> {locked.decisionHash}
            </Text>
            <Inline space="space.100">
              <Button
                appearance="subtle"
                onClick={() => void handleUnlock()}
                isDisabled={isBusy}
                isLoading={busyAction === "unlock"}
              >
                Unlock for Re-Simulation
              </Button>
            </Inline>
          </Stack>
        </SectionMessage>
      ) : null}

      {analysis ? (
        <Stack space="space.200">
          <Text>
            <Strong>Container:</Strong> {analysis.context.disruption.containerId} |{" "}
            <Strong>Cargo:</Strong> {analysis.context.disruption.totalUnits} units delayed{" "}
            {analysis.context.disruption.delayDays} days at {analysis.context.disruption.blockedPort} |{" "}
            <Strong>Graph Nodes Traversed:</Strong> {analysis.context.graphNodesTraversed} |{" "}
            <Strong>Plans Evaluated:</Strong> {analysis.solved.evaluatedCandidates} (pruned{" "}
            {analysis.solved.prunedDominated} dominated)
          </Text>

          <Heading as="h4">Pareto-Optimal Reroute Options</Heading>
          <DynamicTable
            head={{
              cells: [
                { key: "opt", content: "Option" },
                { key: "strategy", content: "Strategy" },
                { key: "cash", content: "Cash Outlay" },
                { key: "risk", content: "SLA + Downtime" },
                { key: "exposure", content: "Total Exposure" },
                { key: "delay", content: "Delivery" },
                { key: "savings", content: "Net Savings" }
              ]
            }}
            rows={optionRows}
          />

          <Inline space="space.100">
            {analysis.solved.topOptions.map((plan) => (
              <Button
                key={plan.id}
                appearance={plan.id === analysis.solved.recommendedPlanId ? "primary" : "default"}
                onClick={() => void handleApprove(plan)}
                isDisabled={isBusy || locked !== null}
                isLoading={busyAction === `approve-${plan.id}`}
              >
                Approve & Execute Option {plan.optionLabel ?? "-"}
              </Button>
            ))}
          </Inline>

          {analysis.context.policySource === "KVS_FALLBACK" ? (
            <Inline space="space.100" alignBlock="center">
              <Text>
                <Strong>Live Rate Sensitivity Test:</Strong>
              </Text>
              <Button
                appearance="subtle"
                onClick={() => void handleSimulateRate(44000, "2x Air Rate ($440/u)")}
                isDisabled={isBusy}
                isLoading={busyAction === "rate"}
              >
                Simulate 2x Air Rate ($440/u)
              </Button>
              <Button
                appearance="subtle"
                onClick={() => void handleSimulateRate(22000, "Default Air Rate ($220/u)")}
                isDisabled={isBusy}
                isLoading={busyAction === "rate"}
              >
                Restore $220/u Air Rate
              </Button>
            </Inline>
          ) : null}

          <Heading as="h4">Downstream Blast Radius</Heading>
          <DynamicTable
            head={{
              cells: [
                { key: "key", content: "Issue" },
                { key: "title", content: "Downstream Dependency" },
                { key: "units", content: "Units" },
                { key: "due", content: "Deadline" },
                { key: "tier", content: "SLA Tier" },
                { key: "downtime", content: "Downtime Cost" }
              ]
            }}
            rows={dependencyRows}
          />

          <Text>
            <Strong>Policy Sources:</Strong>{" "}
            {analysis.solved.citations
              .map((c) => `${c.title}${c.version ? ` v${c.version}` : ""} [${c.sourceType}]`)
              .join(" | ")}
          </Text>
        </Stack>
      ) : null}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
