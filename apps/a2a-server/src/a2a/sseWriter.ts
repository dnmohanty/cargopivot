import crypto from "node:crypto";
import type { A2AArtifact, A2AMessage, A2ATask, TaskState } from "./types.js";

export interface SseSink {
  writeSSE(message: { data: string }): Promise<void>;
}

export function buildCollapsedSection(summary: string, bodyLines: string[]): string {
  const body = bodyLines.join("\n");
  return `<details>\n<summary>${summary}</summary>\n\n${body}\n\n</details>`;
}

export function makeAgentMessage(
  contextId: string,
  taskId: string,
  text: string
): A2AMessage {
  return {
    role: "ROLE_AGENT",
    messageId: crypto.randomUUID(),
    contextId,
    taskId,
    parts: [{ kind: "text", text }]
  };
}

export async function emitInitialTask(
  sink: SseSink,
  rpcId: string | number | null,
  task: A2ATask
): Promise<void> {
  await sink.writeSSE({
    data: JSON.stringify({
      jsonrpc: "2.0",
      id: rpcId,
      result: { task }
    })
  });
}

export async function emitStatusUpdate(
  sink: SseSink,
  rpcId: string | number | null,
  params: {
    taskId: string;
    contextId: string;
    state: TaskState;
    final: boolean;
    message?: A2AMessage;
  }
): Promise<void> {
  await sink.writeSSE({
    data: JSON.stringify({
      jsonrpc: "2.0",
      id: rpcId,
      result: {
        statusUpdate: {
          taskId: params.taskId,
          contextId: params.contextId,
          final: params.final,
          status: {
            state: params.state,
            timestamp: new Date().toISOString(),
            message: params.message
          }
        }
      }
    })
  });
}

export async function emitArtifactUpdate(
  sink: SseSink,
  rpcId: string | number | null,
  params: {
    taskId: string;
    contextId: string;
    artifact: A2AArtifact;
  }
): Promise<void> {
  await sink.writeSSE({
    data: JSON.stringify({
      jsonrpc: "2.0",
      id: rpcId,
      result: {
        artifactUpdate: {
          taskId: params.taskId,
          contextId: params.contextId,
          artifact: params.artifact
        }
      }
    })
  });
}
