import { serve } from "@hono/node-server";
import { createA2AApp } from "./app.js";

const port = Number(process.env.PORT ?? "8080");
const expectedAppId = process.env.FORGE_APP_ID ?? "";
const skipFitVerifyLocal = process.env.SKIP_FIT_VERIFY_LOCAL === "true";

const app = createA2AApp({
  expectedAppId,
  skipFitVerifyLocal
});

serve({ fetch: app.fetch, port }, (info) => {
  console.log(`CargoPivot A2A server listening on port ${info.port}`);
});
