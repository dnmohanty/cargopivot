import { describe, expect, it } from "vitest";
import { getRotterdamSampleScenario } from "@cargopivot/solver";
import { createA2AApp } from "../src/app.js";
import type { AtlassianBridge } from "../src/bridge/atlassian.js";

function createMockBridge(): AtlassianBridge {
  let executionCalls = 0;
  return {
    async loadDisruptionContext(_auth, issueKey) {
      return {
        disruption: { ...getRotterdamSampleScenario(), issueKey },
        projectKey: issueKey.split("-")[0] ?? "CP",
        contextSource: "TEAMWORK_GRAPH",
        graphNodesTraversed: 5,
        notes: []
      };
    },
    async executeApprovedPlan(_auth, params) {
      executionCalls += 1;
      return {
        idempotencyKey: params.idempotencyKey,
        decisionHash: params.plan.decisionHash,
        approvedOptionLabel: params.plan.optionLabel ?? "A",
        approvedPlanTitle: params.plan.title,
        createdSubtasks: [
          { key: "CP-201", summary: "Book Air Waybill" },
          { key: "CP-202", summary: "File Split Customs Manifest" },
          { key: "CP-203", summary: "Send Factory ETA Notice" }
        ],
        reusedExistingExecution: executionCalls > 1,
        jiraCommentPosted: true,
        confluencePage: {
          id: "99001",
          title: `Freight Deviation Record — ${params.disruption.containerId}`
        },
        confluenceStatus: "CREATED"
      };
    }
  };
}

function parseSseFrames(raw: string): Array<Record<string, unknown>> {
  return raw
    .split(/\r?\n\r?\n/)
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.startsWith("data:"))
    .map((chunk) => JSON.parse(chunk.replace(/^data:\s*/, "")) as Record<string, unknown>);
}

describe("CargoPivot A2A 1.0 server", () => {
  it("returns health metadata", async () => {
    const app = createA2AApp({
      expectedAppId: "ari:cloud:ecosystem::app/test",
      skipFitVerifyLocal: true,
      bridge: createMockBridge()
    });
    const res = await app.request("/health");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; service: string };
    expect(body.status).toBe("ok");
    expect(body.service).toBe("cargopivot-a2a");
  });

  it("rejects missing FIT bearer token when verification is enabled", async () => {
    const app = createA2AApp({
      expectedAppId: "ari:cloud:ecosystem::app/test",
      skipFitVerifyLocal: false,
      bridge: createMockBridge()
    });
    const res = await app.request("/a2a/json-rpc", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "message/send" })
    });
    expect(res.status).toBe(401);
  });

  it("streams collapsed SSE steps, pauses at input-required, and executes on approval", async () => {
    const app = createA2AApp({
      expectedAppId: "ari:cloud:ecosystem::app/test",
      skipFitVerifyLocal: true,
      bridge: createMockBridge()
    });

    const turn1Res = await app.request("/a2a/json-rpc", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-local-cloud-id": "cloud-a",
        "x-local-user-id": "user-1"
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "req-1",
        method: "message/stream",
        params: {
          message: {
            parts: [{ kind: "text", text: "Analyze CP-101 Rotterdam delay" }]
          }
        }
      })
    });

    expect(turn1Res.status).toBe(200);
    const turn1Frames = parseSseFrames(await turn1Res.text());
    expect(turn1Frames.length).toBeGreaterThanOrEqual(5);

    const firstResult = turn1Frames[0]?.result as { task: { id: string; contextId: string; status: { state: string } } };
    expect(firstResult.task.status.state).toBe("TASK_STATE_WORKING");
    const { id: taskId, contextId } = firstResult.task;

    const finalTurn1 = turn1Frames[turn1Frames.length - 1]?.result as {
      statusUpdate: { final: boolean; status: { state: string; message: { parts: Array<{ text: string }> } } };
    };
    expect(finalTurn1.statusUpdate.final).toBe(true);
    expect(finalTurn1.statusUpdate.status.state).toBe("TASK_STATE_INPUT_REQUIRED");
    expect(finalTurn1.statusUpdate.status.message.parts[0]?.text).toContain("$25,100");

    const turn2Res = await app.request("/a2a/json-rpc", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-local-cloud-id": "cloud-a",
        "x-local-user-id": "user-1"
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "req-2",
        method: "message/stream",
        params: {
          message: {
            contextId,
            parts: [{ kind: "text", text: "Approve Option A" }]
          }
        }
      })
    });

    expect(turn2Res.status).toBe(200);
    const turn2Frames = parseSseFrames(await turn2Res.text());
    const lastFrame = turn2Frames[turn2Frames.length - 1]?.result as {
      statusUpdate: { final: boolean; status: { state: string; message: { parts: Array<{ text: string }> } } };
    };
    expect(lastFrame.statusUpdate.final).toBe(true);
    expect(lastFrame.statusUpdate.status.state).toBe("TASK_STATE_COMPLETED");
    expect(lastFrame.statusUpdate.status.message.parts[0]?.text).toContain("CP-201");

    const getTaskRes = await app.request("/a2a/json-rpc", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-local-cloud-id": "cloud-a",
        "x-local-user-id": "user-1"
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "req-3",
        method: "tasks/get",
        params: { id: taskId }
      })
    });
    expect(getTaskRes.status).toBe(200);
    const getBody = (await getTaskRes.json()) as { result: { task: { status: { state: string } } } };
    expect(getBody.result.task.status.state).toBe("TASK_STATE_COMPLETED");
  });

  it("enforces strict per-user task isolation on tasks/get and tasks/cancel", async () => {
    const app = createA2AApp({
      expectedAppId: "ari:cloud:ecosystem::app/test",
      skipFitVerifyLocal: true,
      bridge: createMockBridge()
    });

    const createRes = await app.request("/a2a/json-rpc", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-local-cloud-id": "cloud-a",
        "x-local-user-id": "user-owner"
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "iso-1",
        method: "message/send",
        params: {
          message: { parts: [{ kind: "text", text: "Analyze CP-101" }] }
        }
      })
    });
    const created = (await createRes.json()) as { result: { task: { id: string } } };
    const taskId = created.result.task.id;

    const otherUserRes = await app.request("/a2a/json-rpc", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-local-cloud-id": "cloud-a",
        "x-local-user-id": "user-intruder"
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "iso-2",
        method: "tasks/get",
        params: { id: taskId }
      })
    });
    expect(otherUserRes.status).toBe(404);

    const ownerCancelRes = await app.request("/a2a/json-rpc", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-local-cloud-id": "cloud-a",
        "x-local-user-id": "user-owner"
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "iso-3",
        method: "tasks/cancel",
        params: { id: taskId }
      })
    });
    expect(ownerCancelRes.status).toBe(200);
    const canceled = (await ownerCancelRes.json()) as {
      result: { task: { status: { state: string } } };
    };
    expect(canceled.result.task.status.state).toBe("TASK_STATE_CANCELED");
  });

  it("stays in input-required when user sends an ambiguous reply", async () => {
    const app = createA2AApp({
      expectedAppId: "ari:cloud:ecosystem::app/test",
      skipFitVerifyLocal: true,
      bridge: createMockBridge()
    });

    const first = await app.request("/a2a/json-rpc", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "message/send",
        params: { message: { parts: [{ kind: "text", text: "Check CP-101" }] } }
      })
    });
    const firstJson = (await first.json()) as { result: { task: { contextId: string } } };

    const second = await app.request("/a2a/json-rpc", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "message/send",
        params: {
          message: {
            contextId: firstJson.result.task.contextId,
            parts: [{ kind: "text", text: "Can you explain the weather?" }]
          }
        }
      })
    });
    const secondJson = (await second.json()) as {
      result: { task: { status: { state: string } } };
    };
    expect(secondJson.result.task.status.state).toBe("TASK_STATE_INPUT_REQUIRED");
  });
});
