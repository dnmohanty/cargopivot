import crypto from "node:crypto";
import {
  isTerminalState,
  type A2AArtifact,
  type A2AMessage,
  type A2ATask,
  type StoredTaskRecord,
  type TaskState
} from "./types.js";

export class TaskStateStore {
  private readonly tasksById = new Map<string, StoredTaskRecord>();
  private readonly activeTaskByScope = new Map<string, string>();
  private readonly executedIdempotencyKeys = new Map<string, string>();

  private scopeKey(cloudId: string, userAccountId: string, contextId: string): string {
    return `${cloudId}::${userAccountId}::${contextId}`;
  }

  private taskKey(cloudId: string, userAccountId: string, taskId: string): string {
    return `${cloudId}::${userAccountId}::task::${taskId}`;
  }

  public getActiveTask(
    cloudId: string,
    userAccountId: string,
    contextId: string
  ): StoredTaskRecord | undefined {
    const taskId = this.activeTaskByScope.get(
      this.scopeKey(cloudId, userAccountId, contextId)
    );
    if (!taskId) {
      return undefined;
    }
    return this.tasksById.get(this.taskKey(cloudId, userAccountId, taskId));
  }

  public getTaskById(
    cloudId: string,
    userAccountId: string,
    taskId: string
  ): StoredTaskRecord | undefined {
    return this.tasksById.get(this.taskKey(cloudId, userAccountId, taskId));
  }

  public createTask(params: {
    cloudId: string;
    userAccountId: string;
    contextId: string;
    issueKey: string;
    initialUserMessage?: A2AMessage;
  }): StoredTaskRecord {
    const scope = this.scopeKey(
      params.cloudId,
      params.userAccountId,
      params.contextId
    );
    const existingTaskId = this.activeTaskByScope.get(scope);
    if (existingTaskId) {
      const existing = this.tasksById.get(
        this.taskKey(params.cloudId, params.userAccountId, existingTaskId)
      );
      if (existing && !isTerminalState(existing.state)) {
        throw new Error("Active task already exists for this context");
      }
    }

    const now = new Date().toISOString();
    const taskId = crypto.randomUUID();
    const record: StoredTaskRecord = {
      cloudId: params.cloudId,
      userAccountId: params.userAccountId,
      contextId: params.contextId,
      taskId,
      issueKey: params.issueKey,
      state: "TASK_STATE_WORKING",
      createdAt: now,
      updatedAt: now,
      artifacts: [],
      history: params.initialUserMessage ? [params.initialUserMessage] : []
    };

    this.tasksById.set(
      this.taskKey(params.cloudId, params.userAccountId, taskId),
      record
    );
    this.activeTaskByScope.set(scope, taskId);
    return record;
  }

  public transition(
    record: StoredTaskRecord,
    nextState: TaskState,
    message?: A2AMessage
  ): StoredTaskRecord {
    record.state = nextState;
    record.updatedAt = new Date().toISOString();
    if (message) {
      record.lastMessage = message;
      record.history.push(message);
    }
    if (isTerminalState(nextState)) {
      const scope = this.scopeKey(
        record.cloudId,
        record.userAccountId,
        record.contextId
      );
      if (this.activeTaskByScope.get(scope) === record.taskId) {
        this.activeTaskByScope.delete(scope);
      }
    }
    return record;
  }

  public appendArtifact(record: StoredTaskRecord, artifact: A2AArtifact): void {
    record.artifacts.push(artifact);
    record.updatedAt = new Date().toISOString();
  }

  public recordIdempotency(
    cloudId: string,
    idempotencyKey: string,
    taskId: string
  ): void {
    this.executedIdempotencyKeys.set(`${cloudId}::${idempotencyKey}`, taskId);
  }

  public hasExecuted(cloudId: string, idempotencyKey: string): boolean {
    return this.executedIdempotencyKeys.has(`${cloudId}::${idempotencyKey}`);
  }

  public toA2ATask(record: StoredTaskRecord): A2ATask {
    return {
      id: record.taskId,
      contextId: record.contextId,
      status: {
        state: record.state,
        timestamp: record.updatedAt,
        message: record.lastMessage
      },
      artifacts: record.artifacts.length > 0 ? record.artifacts : undefined,
      history: record.history
    };
  }
}
