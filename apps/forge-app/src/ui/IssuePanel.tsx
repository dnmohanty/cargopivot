import React, { useCallback, useEffect, useState } from "react";
import ForgeReconciler, {
  Box,
  Button,
  DynamicTable,
  Heading,
  Inline,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Strong,
  Text,
  xcss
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
  baselineHoldPlan?: ReroutePlan;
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
  scenarioLabel?: string;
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
  lockedDecision: LockedDecisionRecord;
  execution: {
    reusedExisting: boolean;
    confluenceStatus: string;
    jiraCommentPosted: boolean;
  };
}

const kpiCardStyle = xcss({
  backgroundColor: "elevation.surface.sunken",
  borderColor: "color.border",
  borderStyle: "solid",
  borderWidth: "border.width",
  borderRadius: "radius.small",
  padding: "space.150"
});

const rationaleCardStyle = xcss({
  backgroundColor: "elevation.surface.sunken",
  borderColor: "color.border",
  borderStyle: "solid",
  borderWidth: "border.width",
  borderRadius: "radius.small",
  padding: "space.150"
});

function formatUsd(cents: number): string {
  const negative = cents < 0;
  const abs = Math.abs(Math.round(cents));
  const dollars = Math.floor(abs / 100);
  const rem = abs % 100;
  const formattedDollars = dollars.toLocaleString("en-US");
  const suffix = rem === 0 ? "" : `.${rem.toString().padStart(2, "0")}`;
  return `${negative ? "-" : ""}$${formattedDollars}${suffix}`;
}

function compactPlanLabel(plan: ReroutePlan): string {
  if (plan.legs.length === 1) {
    const leg = plan.legs[0];
    if (!leg) {
      return plan.title;
    }
    if (leg.mode === "HOLD") {
      return `Hold (${leg.units}u, Day +${leg.arrivalDay})`;
    }
    if (leg.mode === "AIR") {
      return `Full Air (${leg.units}u, Day +${leg.arrivalDay})`;
    }
    return `Antwerp + Rail (${leg.units}u, Day +${leg.arrivalDay})`;
  }
  const summary = plan.legs
    .map((leg) => {
      const shortMode =
        leg.mode === "AIR"
          ? "Air"
          : leg.mode === "HOLD"
            ? "Hold"
            : "Antwerp Rail";
      return `${leg.units}u ${shortMode}`;
    })
    .join(" + ");
  return `Split: ${summary}`;
}

function buildOptionRationale(
  plan: ReroutePlan,
  recommended: ReroutePlan | undefined
): string {
  const riskTotal = plan.slaPenaltyCents + plan.downtimeCostCents;
  const costDeltaVsBest = recommended
    ? plan.totalExposureCents - recommended.totalExposureCents
    : 0;

  if (plan.strategyTag === "BASELINE_HOLD") {
    return `Zero upfront freight spend, but incurs ${formatUsd(riskTotal)} in SLA penalties and downtime (+${plan.maxLateDays}d late).`;
  }

  if (plan.id === recommended?.id) {
    if (plan.maxLateDays === 0) {
      return `Lowest total exposure and meets every downstream deadline on time, saving ${formatUsd(plan.netSavingsVsHoldCents)} vs. holding.`;
    }
    return `Lowest total exposure (saves ${formatUsd(plan.netSavingsVsHoldCents)} vs. hold), accepting a +${plan.maxLateDays}d slip to avoid high emergency air spend.`;
  }

  if (plan.strategyTag === "ZERO_DELAY" || plan.maxLateDays === 0) {
    return `Eliminates all SLA breaches and factory downtime (On Time) at ${formatUsd(costDeltaVsBest)} higher total cost than Option ${recommended?.optionLabel ?? "A"}.`;
  }

  return `Reduces upfront cash outlay to ${formatUsd(plan.cashOutlayCents)}, trading +${plan.maxLateDays}d delay (${formatUsd(costDeltaVsBest)} higher total exposure than Option ${recommended?.optionLabel ?? "A"}).`;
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
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to initialize CargoPivot panel"
      );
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

  const handleSeedDemo = async (scenario: "rotterdam" | "tradeoff") => {
    setBusyAction(`seed-${scenario}`);
    setErrorMsg(null);
    setNotice(null);
    try {
      const seeded = await invoke<DemoSeedState>("seedDemoScenario", {
        projectKey: panelState?.projectKey,
        scenario
      });
      setPanelState((prev) => (prev ? { ...prev, seedState: seeded } : prev));
      setNotice(
        `Seeded ${seeded.scenarioLabel ?? scenario}! Open disruption ticket ${seeded.disruptionIssueKey} (linked to ${seeded.dependencyIssueKeys.join(", ")}) and click Run Reroute Analysis.`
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
      const decision = result.lockedDecision;
      setNotice(
        result.execution.reusedExisting
          ? `Idempotency guard matched existing execution for Option ${decision.optionLabel} (zero duplicate subtasks created).`
          : `Executed Option ${decision.optionLabel}: created ${decision.createdSubtasks.length} recovery work item(s) and locked SHA-256 hash.`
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

  const recommendedPlan = analysis?.solved.topOptions.find(
    (p) => p.id === analysis.solved.recommendedPlanId
  ) ?? analysis?.solved.topOptions[0];

  const baselineHold =
    analysis?.solved.baselineHoldPlan ??
    analysis?.solved.topOptions.find((p) => p.strategyTag === "BASELINE_HOLD");

  const hasTradeoff = Boolean(
    recommendedPlan &&
      recommendedPlan.maxLateDays > 0 &&
      analysis?.solved.topOptions.some((p) => p.maxLateDays === 0)
  );

  const dependencyRows = (analysis?.context.disruption.dependencies ?? []).map((dep) => ({
    key: dep.issueKey,
    cells: [
      {
        key: "dep",
        content: (
          <Stack space="space.050">
            <Strong>{dep.issueKey}</Strong>
            <Text>{dep.title}</Text>
          </Stack>
        )
      },
      { key: "cargo", content: `${dep.unitsRequired}u · Day +${dep.dueInDays}` },
      { key: "tier", content: <Lozenge appearance="inprogress">{dep.slaTierId}</Lozenge> },
      { key: "downtime", content: `${formatUsd(dep.dailyDowntimeCents)}/d` }
    ]
  }));

  const optionRows = (analysis?.solved.topOptions ?? []).map((plan) => {
    const isRecommended = plan.id === analysis?.solved.recommendedPlanId;
    const isZeroDelayAlt = !isRecommended && plan.strategyTag === "ZERO_DELAY";
    const riskTotal = plan.slaPenaltyCents + plan.downtimeCostCents;
    return {
      key: plan.id,
      cells: [
        {
          key: "plan",
          content: (
            <Stack space="space.050">
              <Inline space="space.050" alignBlock="center">
                <Strong>Option {plan.optionLabel ?? "-"}</Strong>
                {isRecommended ? <Lozenge appearance="success">Best Cost</Lozenge> : null}
                {isZeroDelayAlt ? <Lozenge appearance="inprogress">Zero Delay</Lozenge> : null}
              </Inline>
              <Text>{compactPlanLabel(plan)}</Text>
            </Stack>
          )
        },
        { key: "cash", content: formatUsd(plan.cashOutlayCents) },
        { key: "risk", content: formatUsd(riskTotal) },
        {
          key: "total",
          content: (
            <Stack space="space.050">
              <Strong>{formatUsd(plan.totalExposureCents)}</Strong>
              <Text>
                {plan.netSavingsVsHoldCents > 0
                  ? `Saves ${formatUsd(plan.netSavingsVsHoldCents)}`
                  : "Baseline"}
              </Text>
            </Stack>
          )
        },
        {
          key: "eta",
          content:
            plan.maxLateDays === 0 ? (
              <Lozenge appearance="success">On Time</Lozenge>
            ) : (
              <Lozenge appearance={plan.maxLateDays <= 2 ? "moved" : "removed"}>
                +{plan.maxLateDays}d late
              </Lozenge>
            )
        }
      ]
    };
  });

  return (
    <Stack space="space.200">
      <Inline spread="space-between" alignBlock="center" shouldWrap>
        <Heading as="h3">CargoPivot Reroute Console</Heading>
        <Inline space="space.100" alignBlock="center" shouldWrap>
          {analysis ? (
            <Lozenge appearance={analysis.context.badgeTone}>
              {analysis.context.badgeLabel}
            </Lozenge>
          ) : null}
          {analysis ? (
            <Lozenge
              appearance={
                analysis.context.policySource === "CONFLUENCE" ? "success" : "default"
              }
            >
              Policy: {analysis.context.policySource === "CONFLUENCE" ? "Confluence Live" : "KVS Editable"}
            </Lozenge>
          ) : null}
        </Inline>
      </Inline>

      <Inline space="space.100" shouldWrap>
        <Button
          appearance="primary"
          onClick={() => void handleAnalyze()}
          isDisabled={isBusy}
        >
          Run Reroute Analysis
        </Button>
        <Button
          appearance="default"
          onClick={() => void handleSeedDemo("rotterdam")}
          isDisabled={isBusy}
        >
          Seed Rotterdam Split Scenario
        </Button>
        <Button
          appearance="default"
          onClick={() => void handleSeedDemo("tradeoff")}
          isDisabled={isBusy}
        >
          Seed Cost-vs-Delay Trade-Off
        </Button>
        {panelState?.seedState?.seeded ? (
          <Button
            appearance="subtle"
            onClick={() => void handleResetDemo()}
            isDisabled={isBusy}
          >
            Reset Demo
          </Button>
        ) : null}
      </Inline>

      {isBusy ? (
        <Inline space="space.100" alignBlock="center">
          <Spinner size="small" />
          <Text>
            {busyAction === "init"
              ? "Loading disruption context and Pareto frontier..."
              : "Processing CargoPivot operation..."}
          </Text>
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
            Seed the Rotterdam Split scenario (MSKU-4920, clear split-routing win) or the
            Cost-vs-Delay Trade-Off scenario (CMAU-7812, cheapest cost vs. zero-delay executive
            decision). Each creates a live disruption ticket, 2 linked downstream factory tasks,
            and 3 carrier/SLA policy tables.
          </Text>
        </SectionMessage>
      ) : panelState.seedState.disruptionIssueKey !== panelState.issueKey ? (
        <SectionMessage title="Seeded Disruption Ticket Ready" appearance="information">
          <Text>
            Latest seeded ticket: <Strong>{panelState.seedState.disruptionIssueKey}</Strong>
            {panelState.seedState.scenarioLabel ? ` — ${panelState.seedState.scenarioLabel}` : ""}{" "}
            (dependencies: {panelState.seedState.dependencyIssueKeys.join(", ")}). Open that
            ticket to review options or approve execution.
          </Text>
        </SectionMessage>
      ) : null}

      {locked ? (
        <SectionMessage
          title={`Approved & Locked — Option ${locked.optionLabel}`}
          appearance="success"
        >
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
              >
                Unlock for Re-Simulation
              </Button>
            </Inline>
          </Stack>
        </SectionMessage>
      ) : null}

      {analysis && recommendedPlan ? (
        <Stack space="space.200">
          <Inline space="space.150" shouldWrap>
            <Box xcss={kpiCardStyle}>
              <Stack space="space.050">
                <Text>Recommended Plan</Text>
                <Inline space="space.050" alignBlock="center">
                  <Heading as="h4">Option {recommendedPlan.optionLabel ?? "A"}</Heading>
                  <Lozenge appearance="success">
                    {formatUsd(recommendedPlan.totalExposureCents)}
                  </Lozenge>
                </Inline>
                <Text>{compactPlanLabel(recommendedPlan)}</Text>
              </Stack>
            </Box>

            <Box xcss={kpiCardStyle}>
              <Stack space="space.050">
                <Text>Projected Savings vs. Hold</Text>
                <Heading as="h4">
                  {formatUsd(recommendedPlan.netSavingsVsHoldCents)}
                </Heading>
                <Text>
                  vs. {formatUsd(baselineHold?.totalExposureCents ?? recommendedPlan.totalExposureCents)}{" "}
                  hold exposure
                </Text>
              </Stack>
            </Box>

            <Box xcss={kpiCardStyle}>
              <Stack space="space.050">
                <Text>Delivery & Frontier Impact</Text>
                <Inline space="space.050" alignBlock="center">
                  <Lozenge
                    appearance={
                      recommendedPlan.maxLateDays === 0
                        ? "success"
                        : recommendedPlan.maxLateDays <= 2
                          ? "moved"
                          : "removed"
                    }
                  >
                    {recommendedPlan.maxLateDays === 0
                      ? "On Time (0d late)"
                      : `+${recommendedPlan.maxLateDays}d late`}
                  </Lozenge>
                </Inline>
                <Text>
                  {analysis.solved.evaluatedCandidates} evaluated · {analysis.solved.prunedDominated} pruned
                </Text>
              </Stack>
            </Box>
          </Inline>

          {hasTradeoff ? (
            <SectionMessage title="Executive Trade-Off Detected" appearance="warning">
              <Text>
                No single route wins on both cost and speed: Option {recommendedPlan.optionLabel} minimizes
                total cost but accepts a +{recommendedPlan.maxLateDays}d slip, while the Zero-Delay option
                protects every SLA at a higher freight premium. Select the option matching your risk tolerance.
              </Text>
            </SectionMessage>
          ) : null}

          <Text>
            <Strong>Container:</Strong> {analysis.context.disruption.containerId} ·{" "}
            <Strong>Cargo:</Strong> {analysis.context.disruption.totalUnits}u delayed{" "}
            {analysis.context.disruption.delayDays}d at {analysis.context.disruption.blockedPort} ·{" "}
            <Strong>Graph Nodes:</Strong> {analysis.context.graphNodesTraversed}
          </Text>

          <Heading as="h4">Pareto-Optimal Reroute Options</Heading>
          <DynamicTable
            head={{
              cells: [
                { key: "plan", content: "Plan" },
                { key: "cash", content: "Freight" },
                { key: "risk", content: "Risk" },
                { key: "total", content: "Total" },
                { key: "eta", content: "ETA" }
              ]
            }}
            rows={optionRows}
          />

          <Box xcss={rationaleCardStyle}>
            <Stack space="space.075">
              <Strong>Why These Options Made the Frontier</Strong>
              {analysis.solved.topOptions.map((plan) => (
                <Text key={`why-${plan.id}`}>
                  <Strong>Option {plan.optionLabel ?? "-"}:</Strong>{" "}
                  {buildOptionRationale(plan, recommendedPlan)}
                </Text>
              ))}
            </Stack>
          </Box>

          <Inline space="space.100" shouldWrap>
            {analysis.solved.topOptions.map((plan) => (
              <Button
                key={plan.id}
                appearance={
                  plan.id === analysis.solved.recommendedPlanId ? "primary" : "default"
                }
                onClick={() => void handleApprove(plan)}
                isDisabled={isBusy || locked !== null}
              >
                Approve & Execute Option {plan.optionLabel ?? "-"}
              </Button>
            ))}
          </Inline>

          {analysis.context.policySource === "KVS_FALLBACK" ? (
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Text>
                <Strong>Live Rate Sensitivity Test:</Strong>
              </Text>
              <Button
                appearance="subtle"
                onClick={() => void handleSimulateRate(44000, "2x Air Rate ($440/u)")}
                isDisabled={isBusy}
              >
                Simulate 2x Air Rate ($440/u)
              </Button>
              <Button
                appearance="subtle"
                onClick={() => void handleSimulateRate(22000, "Default Air Rate ($220/u)")}
                isDisabled={isBusy}
              >
                Restore $220/u Air Rate
              </Button>
            </Inline>
          ) : (
            <Text>
              <Strong>Live Policy Tip:</Strong> Edit any dollar value on the linked Confluence
              Carrier Rate Card and click <Strong>Run Reroute Analysis</Strong> to recalculate live.
            </Text>
          )}

          <Heading as="h4">Downstream Blast Radius</Heading>
          <DynamicTable
            head={{
              cells: [
                { key: "dep", content: "Downstream Dependency" },
                { key: "cargo", content: "Demand" },
                { key: "tier", content: "SLA" },
                { key: "downtime", content: "Downtime" }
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
