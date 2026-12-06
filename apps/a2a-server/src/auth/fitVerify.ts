import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";

const ATLASSIAN_JWKS_URL = new URL(
  "https://forge.cdn.prod.atlassian-dev.net/.well-known/jwks.json"
);

const IC_LABEL_PATTERN = /^[a-z0-9_-]{1,50}$/;
const jwks = createRemoteJWKSet(ATLASSIAN_JWKS_URL);

export interface VerifiedFitContext {
  cloudId: string;
  userAccountId: string;
  apiBaseUrl: string;
  appId: string;
  installationId: string;
  icLabel?: string;
}

interface FitInstallationContext {
  name?: string;
  apiBaseUrl?: string;
  contextAri?: string;
  cloudId?: string;
}

interface RawFitClaims extends JWTPayload {
  principal?: string;
  actorAccountId?: string;
  icLabel?: string;
  app?: {
    id?: string;
    apiBaseUrl?: string;
    installationId?: string;
    installation?: {
      id?: string;
      contexts?: FitInstallationContext[];
    };
  };
  context?: {
    cloudId?: string;
    accountId?: string;
  };
}

function extractCloudIdFromContext(ctx?: FitInstallationContext): string {
  if (!ctx) return "";
  if (ctx.cloudId) return ctx.cloudId;
  if (ctx.contextAri) {
    const ariMatch = ctx.contextAri.match(/site\/([^/]+)$/);
    if (ariMatch?.[1]) return ariMatch[1];
  }
  if (ctx.apiBaseUrl) {
    const urlMatch = ctx.apiBaseUrl.match(/\/ex\/(?:jira|confluence)\/([^/]+)/);
    if (urlMatch?.[1]) return urlMatch[1];
  }
  return "";
}

export async function verifyForgeInvocationToken(
  authorizationHeader: string | undefined,
  expectedAppId: string
): Promise<VerifiedFitContext> {
  if (!expectedAppId) {
    throw new Error("FORGE_APP_ID is not configured");
  }
  if (!authorizationHeader || !authorizationHeader.startsWith("Bearer ")) {
    throw new Error("Missing Bearer token");
  }

  const token = authorizationHeader.slice("Bearer ".length).trim();
  const { payload } = await jwtVerify(token, jwks, {
    issuer: "forge/invocation-token",
    audience: expectedAppId
  });

  const claims = payload as RawFitClaims;
  const appId = claims.app?.id ?? "";
  const installContexts = claims.app?.installation?.contexts ?? [];
  const primaryCtx =
    installContexts.find((c) => c.name?.toLowerCase() === "jira") ??
    installContexts.find((c) => Boolean(c.apiBaseUrl)) ??
    installContexts[0];

  const apiBaseUrl = claims.app?.apiBaseUrl ?? primaryCtx?.apiBaseUrl ?? "";
  const installationId =
    claims.app?.installationId ?? claims.app?.installation?.id ?? "";
  const cloudId =
    claims.context?.cloudId ?? extractCloudIdFromContext(primaryCtx);
  const userAccountId =
    claims.principal ?? claims.actorAccountId ?? claims.context?.accountId ?? "";
  const icLabel = claims.icLabel;

  if (!appId || appId !== expectedAppId) {
    throw new Error("App ID mismatch");
  }

  if (!cloudId || !apiBaseUrl) {
    throw new Error(
      `Missing tenant context in FIT (cloudId=${Boolean(cloudId)}, apiBaseUrl=${Boolean(apiBaseUrl)}, contexts=${installContexts.length})`
    );
  }

  if (icLabel !== undefined && !IC_LABEL_PATTERN.test(icLabel)) {
    throw new Error("Invalid icLabel claim");
  }

  return {
    cloudId,
    userAccountId: userAccountId || "anonymous",
    apiBaseUrl: apiBaseUrl.replace(/\/$/, ""),
    appId,
    installationId,
    icLabel
  };
}
