import crypto from "node:crypto";
import {
  formatOptionComparisonMarkdown,
  formatUsdCents,
  parseApprovalChoice,
  solveReroutePlans
} from "@cargopivot/solver";
import type { VerifiedFitContext } from "../auth/fitVerify.js";
import type { AtlassianBridge } from "../bridge/atlassian.js";
import {
  buildCollapsedSection,
  emitArtifactUpdate,
  emitInitialTask,
  emitStatusUpdate,
  makeAgentMessage,
  type SseSink
} from "./sseWriter.js";
import type { TaskStateStore } from "./stateMachine.js";
import {
  isTerminalState,
  type A2AArtifact,
  type A2AMessage,
  type ExecutionSummary,
  type JsonRpcRequest,
  type StoredTaskRecord
} from "./types.js";

export interface RequestExecutionContext {
  fit: VerifiedFitContext;
  userOAuthToken?: string;
  store: TaskStateStore;
  bridge: AtlassianBridge;
}

function extractUserText(req: JsonRpcRequest): string {
  const parts = req.params?.message?.parts ?? [];
  return parts
    .map((part) => (typeof part.text === "string" ? part.text : ""))
    .filter((t) => t.length > 0)
    .join("\n")
    .trim();
}

function extractIssueKeyFromRequest(req: JsonRpcRequest): string {
  const parts = req.params?.message?.parts ?? [];
  for (const part of parts) {
    if (part.data && typeof part.data === "object") {
      const issueKey = part.data.issueKey ?? part.data.key;
      if (typeof issueKey === "string" && /^[A-Z][A-Z0-9_]+-\d+$/.test(issueKey)) {
        return issueKey;
      }
      const issueObj = part.data.issue as { key?: unknown } | undefined;
      if (issueObj && typeof issueObj.key === "string") {
        return issueObj.key;
      }
    }
  }

  const text = extractUserText(req);
  const match = text.match(/\b([A-Z][A-Z0-9_]+-\d+)\b/);
  return match?.[1] ?? "CP-101";
}

function formatExecutionMarkdown(summary: ExecutionSummary): string {
  const lines = [
    `### CargoPivot Execution Complete — Option ${summary.approvedOptionLabel}`,
    "",
    `**Approved Plan:** ${summary.approvedPlanTitle}`,
    `**SHA-256 Decision Hash:** \`${summary.decisionHash}\``,
    summary.reusedExistingExecution
      ? "**Idempotency Check:** Reused existing recovery execution (zero duplicates created)."
      : "**Idempotency Check:** Created new recovery subtasks.",
    "",
    "**Recovery Work Items:**"
  ];

  for (const task of summary.createdSubtasks) {
    lines.push(`- \`${task.key}\`: ${task.summary}`);
  }

  if (summary.confluencePage) {
    lines.push(
      "",
      `**Confluence Deviation Record:** ${summary.confluencePage.title} (Page ID: \`${summary.confluencePage.id}\`)`
    );
  } else {
    lines.push(
      "",
      `**Confluence Deviation Record:** ${summary.confluenceStatus}`
    );
  }

  return lines.join("\n");
}

function buildExecutionArtifact(summary: ExecutionSummary): A2AArtifact {
  return {
    artifactId: crypto.randomUUID(),
    name: "cargopivot-execution-record",
    description: `Executed recovery plan Option ${summary.approvedOptionLabel}`,
    parts: [
      {
         
        data: {
          idempotencyKey: summary.idempotencyKey,
          decisionHash: summary.decisionHash,
          approvedOptionLabel: summary.approvedOptionLabel,
          approvedPlanTitle: summary.approvedPlanTitle,
          createdSubtasks: summary.createdSubtasks,
          confluenceStatus: summary.confluenceStatus,
          ...(summary.confluencePage ? { confluencePage: summary.confluencePage } : {})
        }
      }
    ]
  };
}

async function runAnalysisTurn(
  ctx: RequestExecutionContext,
  rpcId: string | number | null,
  record: StoredTaskRecord,
  sink?: SseSink
): Promise<StoredTaskRecord> {
  if (sink) {
    await emitInitialTask(sink, rpcId, ctx.store.toA2ATask(record));
  }

  const loaded = await ctx.bridge.loadDisruptionContext(
    {
      apiBaseUrl: ctx.fit.apiBaseUrl,
      cloudId: ctx.fit.cloudId,
      userOAuthToken: ctx.userOAuthToken
    },
    record.issueKey
  );

  record.contextSource = loaded.contextSource;
  record.disruptionInput = loaded.disruption;

  if (sink) {
    const graphStep = buildCollapsedSection(
      `Step 1/3: Context & Graph Traversal (${loaded.contextSource})`,
      [
        `- Target Jira Disruption: \`${loaded.disruption.issueKey}\` (Container \`${loaded.disruption.containerId}\`)`,
        `- Traversed **${loaded.graphNodesTraversed}** connected graph & policy nodes`,
        `- Downstream Dependencies: ${loaded.disruption.dependencies.map((d) => `\`${d.issueKey}\` (${d.unitsRequired}u due Day +${d.dueInDays})`).join(", ")}`,
        ...loaded.notes.map((n) => `- Note: ${n}`)
      ]
    );
    await emitStatusUpdate(sink, rpcId, {
      taskId: record.taskId,
      contextId: record.contextId,
      state: "TASK_STATE_WORKING",
      final: false,
      message: makeAgentMessage(record.contextId, record.taskId, graphStep)
    });

    const policyStep = buildCollapsedSection(
      `Step 2/3: Extracted ${loaded.disruption.lanes.length} Carrier Lanes & ${loaded.disruption.slaRules.length} SLA Tiers`,
      loaded.disruption.lanes.map(
        (lane) =>
          `- **${lane.name}** (\`${lane.mode}\`): Day +${lane.transitDays}, Base ${formatUsdCents(lane.baseFeeCents)}, Per-Unit ${formatUsdCents(lane.perUnitCents)}, Cap ${lane.capacityUnits}u`
      )
    );
    await emitStatusUpdate(sink, rpcId, {
      taskId: record.taskId,
      contextId: record.contextId,
      state: "TASK_STATE_WORKING",
      final: false,
      message: makeAgentMessage(record.contextId, record.taskId, policyStep)
    });
  }

  const solved = solveReroutePlans(loaded.disruption);
  record.solverResult = solved;

  if (sink) {
    const solverStep = buildCollapsedSection(
      `Step 3/3: Deterministic Pareto Optimization (${solved.evaluatedCandidates} plans -> ${solved.paretoFrontier.length} Pareto-optimal)`,
      [
        `- Baseline Hold Exposure: **${formatUsdCents(solved.baselineHoldPlan.totalExposureCents)}**`,
        `- Recommended Option A Savings: **${formatUsdCents(solved.topOptions[0]?.netSavingsVsHoldCents ?? 0)}**`,
        `- Pruned Dominated Plans: **${solved.prunedDominated}**`
      ]
    );
    await emitStatusUpdate(sink, rpcId, {
      taskId: record.taskId,
      contextId: record.contextId,
      state: "TASK_STATE_WORKING",
      final: false,
      message: makeAgentMessage(record.contextId, record.taskId, solverStep)
    });
  }

  const comparisonMd = formatOptionComparisonMarkdown(solved);
  const pauseMessage = makeAgentMessage(record.contextId, record.taskId, comparisonMd);
  ctx.store.transition(record, "TASK_STATE_INPUT_REQUIRED", pauseMessage);

  if (sink) {
    await emitStatusUpdate(sink, rpcId, {
      taskId: record.taskId,
      contextId: record.contextId,
      state: "TASK_STATE_INPUT_REQUIRED",
      final: true,
      message: pauseMessage
    });
  }

  return record;
}

async function runApprovalTurn(
  ctx: RequestExecutionContext,
  rpcId: string | number | null,
  record: StoredTaskRecord,
  userText: string,
  sink?: SseSink
): Promise<StoredTaskRecord> {
  if (!record.solverResult || !record.disruptionInput) {
    const failMsg = makeAgentMessage(
      record.contextId,
      record.taskId,
      "Task is missing computed reroute options. Please re-assign the ticket to CargoPivot."
    );
    ctx.store.transition(record, "TASK_STATE_FAILED", failMsg);
    if (sink) {
      await emitStatusUpdate(sink, rpcId, {
        taskId: record.taskId,
        contextId: record.contextId,
        state: "TASK_STATE_FAILED",
        final: true,
        message: failMsg
      });
    }
    return record;
  }

  const selected = parseApprovalChoice(userText, record.solverResult.topOptions);
  if (!selected) {
    const retryMsg = makeAgentMessage(
      record.contextId,
      record.taskId,
      'Could not match an option label. Please reply with **"Approve Option A"**, **"Approve Option B"**, or **"Approve Option C"**.'
    );
    ctx.store.transition(record, "TASK_STATE_INPUT_REQUIRED", retryMsg);
    if (sink) {
      await emitStatusUpdate(sink, rpcId, {
        taskId: record.taskId,
        contextId: record.contextId,
        state: "TASK_STATE_INPUT_REQUIRED",
        final: true,
        message: retryMsg
      });
    }
    return record;
  }

  ctx.store.transition(record, "TASK_STATE_WORKING");

  if (sink) {
    await emitInitialTask(sink, rpcId, ctx.store.toA2ATask(record));
    const execStart = buildCollapsedSection(
      `Executing Option ${selected.optionLabel}: ${selected.title}`,
      [
        `- Decision Hash: \`${selected.decisionHash}\``,
        `- Creating idempotent recovery subtasks and Confluence Freight Deviation Record...`
      ]
    );
    await emitStatusUpdate(sink, rpcId, {
      taskId: record.taskId,
      contextId: record.contextId,
      state: "TASK_STATE_WORKING",
      final: false,
      message: makeAgentMessage(record.contextId, record.taskId, execStart)
    });
  }

  const idempotencyKey = `cargopivot-exec-${selected.decisionHash.slice(0, 12)}`;
  const projectKey = record.issueKey.split("-")[0] ?? "CP";

  const execution = await ctx.bridge.executeApprovedPlan(
    {
      apiBaseUrl: ctx.fit.apiBaseUrl,
      cloudId: ctx.fit.cloudId,
      userOAuthToken: ctx.userOAuthToken
    },
    {
      issueKey: record.issueKey,
      projectKey,
      disruption: record.disruptionInput,
      plan: selected,
      idempotencyKey
    }
  );

  console.log(`[a2a] executed issue=${record.issueKey} option=${selected.optionLabel} subtasks=${execution.createdSubtasks.map((s) => s.key).join(",")} reused=${execution.reusedExistingExecution} hasToken=${Boolean(ctx.userOAuthToken)}`);
  record.approvedPlan = selected;
  record.execution = execution;
  ctx.store.recordIdempotency(ctx.fit.cloudId, idempotencyKey, record.taskId);

  const artifact = buildExecutionArtifact(execution);
  ctx.store.appendArtifact(record, artifact);

  if (sink) {
    await emitArtifactUpdate(sink, rpcId, {
      taskId: record.taskId,
      contextId: record.contextId,
      artifact
    });
  }

  const doneMsg = makeAgentMessage(
    record.contextId,
    record.taskId,
    formatExecutionMarkdown(execution)
  );
  ctx.store.transition(record, "TASK_STATE_COMPLETED", doneMsg);

  if (sink) {
    await emitStatusUpdate(sink, rpcId, {
      taskId: record.taskId,
      contextId: record.contextId,
      state: "TASK_STATE_COMPLETED",
      final: true,
      message: doneMsg
    });
  }

  return record;
}

export async function handleMessageTurn(
  ctx: RequestExecutionContext,
  req: JsonRpcRequest,
  sink?: SseSink
): Promise<StoredTaskRecord> {
  const incomingContextId = req.params?.message?.contextId;
  const contextId = incomingContextId || crypto.randomUUID();
  const userText = extractUserText(req);
  const userMessage: A2AMessage = {
    role: "ROLE_USER",
    messageId: req.params?.message?.messageId ?? crypto.randomUUID(),
    contextId,
    parts: [{ text: userText || "Analyze disruption" }]
  };

  const incomingTaskId = req.params?.message?.taskId;
  const existingActive =
    (incomingTaskId ? ctx.store.getTaskById(ctx.fit.cloudId, ctx.fit.userAccountId, incomingTaskId) : undefined) ??
    (incomingContextId ? ctx.store.getActiveTask(ctx.fit.cloudId, ctx.fit.userAccountId, contextId) : undefined);

  if (existingActive && existingActive.state === "TASK_STATE_INPUT_REQUIRED") {
    existingActive.history.push(userMessage);
    return runApprovalTurn(ctx, req.id, existingActive, userText, sink);
  }

  if (existingActive && !isTerminalState(existingActive.state)) {
    throw new Error("A task is already actively running in this context");
  }

  const issueKey = extractIssueKeyFromRequest(req);
  const record = ctx.store.createTask({
    cloudId: ctx.fit.cloudId,
    userAccountId: ctx.fit.userAccountId,
    contextId,
    issueKey,
    initialUserMessage: userMessage
  });

  return runAnalysisTurn(ctx, req.id, record, sink);
}

export function handleGetTask(
  ctx: RequestExecutionContext,
  req: JsonRpcRequest
): { task?: ReturnType<TaskStateStore["toA2ATask"]>; error?: { code: number; message: string } } {
  const taskId = req.params?.id ?? req.params?.taskId;
  if (!taskId) {
    return { error: { code: -32602, message: "Missing task id" } };
  }
  const record = ctx.store.getTaskById(ctx.fit.cloudId, ctx.fit.userAccountId, taskId);
  if (!record) {
    return { error: { code: -32004, message: "Task not found" } };
  }
  return { task: ctx.store.toA2ATask(record) };
}

export function handleCancelTask(
  ctx: RequestExecutionContext,
  req: JsonRpcRequest
): { task?: ReturnType<TaskStateStore["toA2ATask"]>; error?: { code: number; message: string } } {
  const taskId = req.params?.id ?? req.params?.taskId;
  if (!taskId) {
    return { error: { code: -32602, message: "Missing task id" } };
  }
  const record = ctx.store.getTaskById(ctx.fit.cloudId, ctx.fit.userAccountId, taskId);
  if (!record) {
    return { error: { code: -32004, message: "Task not found" } };
  }
  if (!isTerminalState(record.state)) {
    const cancelMsg = makeAgentMessage(
      record.contextId,
      record.taskId,
      "CargoPivot task canceled by user."
    );
    ctx.store.transition(record, "TASK_STATE_CANCELED", cancelMsg);
  }
  return { task: ctx.store.toA2ATask(record) };
}
