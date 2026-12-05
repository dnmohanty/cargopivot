import crypto from "node:crypto";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { getSolverHealth } from "@cargopivot/solver";
import { verifyForgeInvocationToken } from "./auth/fitVerify.js";

const app = new Hono();

const port = Number(process.env.PORT ?? "8080");
const expectedAppId = process.env.FORGE_APP_ID ?? "";
const skipFitLocal = process.env.SKIP_FIT_VERIFY_LOCAL === "true";

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: string | number | null;
  method: string;
  params?: {
    message?: {
      contextId?: string;
      parts?: Array<{ text?: string }>;
    };
  };
}

app.get("/health", (c) => {
  return c.json({
    status: "ok",
    service: "cargopivot-a2a",
    solver: getSolverHealth()
  });
});

app.post("/a2a/json-rpc", async (c) => {
  if (!skipFitLocal) {
    try {
      await verifyForgeInvocationToken(
        c.req.header("authorization"),
        expectedAppId
      );
    } catch {
      return c.json(
        {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32001, message: "Unauthorized FIT" }
        },
        401
      );
    }
  }

  const body = (await c.req.json()) as JsonRpcRequest;
  const contextId = body.params?.message?.contextId ?? crypto.randomUUID();
  const taskId = crypto.randomUUID();

  if (body.method === "message/stream") {
    return streamSSE(c, async (stream) => {
      await stream.writeSSE({
        data: JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: {
            task: {
              id: taskId,
              contextId,
              status: {
                state: "TASK_STATE_WORKING",
                timestamp: new Date().toISOString()
              }
            }
          }
        })
      });

      await stream.writeSSE({
        data: JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: {
            statusUpdate: {
              taskId,
              contextId,
              final: true,
              status: {
                state: "TASK_STATE_COMPLETED",
                timestamp: new Date().toISOString(),
                message: {
                  role: "ROLE_AGENT",
                  messageId: crypto.randomUUID(),
                  contextId,
                  taskId,
                  parts: [
                    {
                      text: "CargoPivot A2A 1.0 remote agent is online and connected."
                    }
                  ]
                }
              }
            }
          }
        })
      });
    });
  }

  return c.json({
    jsonrpc: "2.0",
    id: body.id,
    result: {
      task: {
        id: taskId,
        contextId,
        status: {
          state: "TASK_STATE_COMPLETED",
          timestamp: new Date().toISOString(),
          message: {
            role: "ROLE_AGENT",
            messageId: crypto.randomUUID(),
            contextId,
            taskId,
            parts: [
              {
                text: "CargoPivot A2A 1.0 remote agent is online."
              }
            ]
          }
        }
      }
    }
  });
});

serve({ fetch: app.fetch, port }, (info) => {
  console.log(`CargoPivot A2A server listening on port ${info.port}`);
});
