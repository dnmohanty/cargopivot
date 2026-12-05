import type { DisruptionInput, ReroutePlan, SolverResult } from "@cargopivot/solver";

export type TaskState =
  | "TASK_STATE_SUBMITTED"
  | "TASK_STATE_WORKING"
  | "TASK_STATE_INPUT_REQUIRED"
  | "TASK_STATE_COMPLETED"
  | "TASK_STATE_CANCELED"
  | "TASK_STATE_FAILED"
  | "TASK_STATE_REJECTED";

export type ContextSource =
  | "TEAMWORK_GRAPH"
  | "JIRA_CONFLUENCE_REST"
  | "SANDBOX_FALLBACK";

export interface A2ATextPart {
  kind?: "text";
  text: string;
}

export interface A2ADataPart {
  kind?: "data";
  data: Record<string, unknown>;
}

export type A2APart = A2ATextPart | A2ADataPart;

export interface A2AMessage {
  role: "ROLE_USER" | "ROLE_AGENT";
  messageId: string;
  contextId?: string;
  taskId?: string;
  parts: A2APart[];
}

export interface A2AArtifact {
  artifactId: string;
  name: string;
  description?: string;
  parts: A2APart[];
}

export interface A2ATaskStatus {
  state: TaskState;
  timestamp: string;
  message?: A2AMessage;
}

export interface A2ATask {
  id: string;
  contextId: string;
  status: A2ATaskStatus;
  artifacts?: A2AArtifact[];
  history?: A2AMessage[];
}

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: string | number | null;
  method: string;
  params?: {
    id?: string;
    taskId?: string;
    message?: {
      messageId?: string;
      contextId?: string;
      taskId?: string;
      role?: string;
      parts?: Array<{
        kind?: string;
        text?: string;
        data?: Record<string, unknown>;
      }>;
    };
  };
}

export interface ExecutionSummary {
  idempotencyKey: string;
  decisionHash: string;
  approvedOptionLabel: string;
  approvedPlanTitle: string;
  createdSubtasks: Array<{ key: string; summary: string; url?: string }>;
  reusedExistingExecution: boolean;
  jiraCommentPosted: boolean;
  confluencePage?: { id: string; title: string; url?: string };
  confluenceStatus: "CREATED" | "REUSED" | "SKIPPED_NO_CONFLUENCE" | "SKIPPED_ERROR";
}

export interface StoredTaskRecord {
  cloudId: string;
  userAccountId: string;
  contextId: string;
  taskId: string;
  issueKey: string;
  state: TaskState;
  createdAt: string;
  updatedAt: string;
  contextSource?: ContextSource;
  disruptionInput?: DisruptionInput;
  solverResult?: SolverResult;
  approvedPlan?: ReroutePlan;
  execution?: ExecutionSummary;
  lastMessage?: A2AMessage;
  artifacts: A2AArtifact[];
  history: A2AMessage[];
}

export function isTerminalState(state: TaskState): boolean {
  return (
    state === "TASK_STATE_COMPLETED" ||
    state === "TASK_STATE_FAILED" ||
    state === "TASK_STATE_CANCELED" ||
    state === "TASK_STATE_REJECTED"
  );
}
