import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { getSolverHealth } from "@cargopivot/solver";
import {
  verifyForgeInvocationToken,
  type VerifiedFitContext
} from "./auth/fitVerify.js";
import {
  handleCancelTask,
  handleGetTask,
  handleMessageTurn
} from "./a2a/handlers.js";
import { TaskStateStore } from "./a2a/stateMachine.js";
import type { JsonRpcRequest } from "./a2a/types.js";
import {
  LiveAtlassianBridge,
  type AtlassianBridge
} from "./bridge/atlassian.js";

export interface AppConfig {
  expectedAppId: string;
  skipFitVerifyLocal: boolean;
  store?: TaskStateStore;
  bridge?: AtlassianBridge;
}

export function createA2AApp(config: AppConfig): Hono {
  const app = new Hono();
  const store = config.store ?? new TaskStateStore();
  const bridge = config.bridge ?? new LiveAtlassianBridge();

  app.get("/health", (c) => {
    return c.json({
      status: "ok",
      service: "cargopivot-a2a",
      solver: getSolverHealth(),
      timestamp: new Date().toISOString()
    });
  });

  app.post("/a2a/json-rpc", async (c) => {
    let fit: VerifiedFitContext;

    if (config.skipFitVerifyLocal) {
      fit = {
        cloudId: c.req.header("x-local-cloud-id") ?? "local-cloud-1",
        userAccountId: c.req.header("x-local-user-id") ?? "local-user-1",
        apiBaseUrl: c.req.header("x-local-api-base") ?? "",
        appId: config.expectedAppId || "local-app",
        installationId: "local-install"
      };
    } else {
      try {
        fit = await verifyForgeInvocationToken(
          c.req.header("authorization"),
          config.expectedAppId
        );
      } catch (err) {
        console.error(
          "[a2a] FIT verification failed:",
          err instanceof Error ? err.message : String(err)
        );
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

    let body: JsonRpcRequest;
    try {
      body = (await c.req.json()) as JsonRpcRequest;
    } catch {
      console.error("[a2a] Invalid JSON-RPC body");
      return c.json(
        {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error" }
        },
        400
      );
    }

    console.log(
      `[a2a] method=${body.method} id=${String(body.id ?? "null")} cloudId=${fit.cloudId}`
    );

    const userOAuthToken = c.req.header("x-forge-oauth-user");
    const execCtx = { fit, userOAuthToken, store, bridge };

    if (body.method === "tasks/get" || body.method === "GetTask") {
      const outcome = handleGetTask(execCtx, body);
      if (outcome.error) {
        return c.json({ jsonrpc: "2.0", id: body.id, error: outcome.error }, 404);
      }
      return c.json({ jsonrpc: "2.0", id: body.id, result: { task: outcome.task } });
    }

    if (body.method === "tasks/cancel" || body.method === "CancelTask") {
      const outcome = handleCancelTask(execCtx, body);
      if (outcome.error) {
        return c.json({ jsonrpc: "2.0", id: body.id, error: outcome.error }, 404);
      }
      return c.json({ jsonrpc: "2.0", id: body.id, result: { task: outcome.task } });
    }

    if (body.method === "message/stream" || body.method === "SendStreamingMessage") {
      return streamSSE(c, async (stream) => {
        try {
          await handleMessageTurn(execCtx, body, stream);
        } catch (err) {
          const message = err instanceof Error ? err.message : "Internal agent error";
          console.error("[a2a] stream handler error:", message);
          await stream.writeSSE({
            data: JSON.stringify({
              jsonrpc: "2.0",
              id: body.id,
              error: { code: -32000, message }
            })
          });
        }
      });
    }

    if (body.method === "message/send" || body.method === "SendMessage") {
      try {
        const record = await handleMessageTurn(execCtx, body);
        return c.json({
          jsonrpc: "2.0",
          id: body.id,
          result: { task: store.toA2ATask(record) }
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : "Internal agent error";
        console.error("[a2a] sync handler error:", message);
        return c.json(
          { jsonrpc: "2.0", id: body.id, error: { code: -32000, message } },
          409
        );
      }
    }

    return c.json(
      {
        jsonrpc: "2.0",
        id: body.id,
        error: { code: -32601, message: `Method not found: ${body.method}` }
      },
      400
    );
  });

  return app;
}
