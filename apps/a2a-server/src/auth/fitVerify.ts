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

interface RawFitClaims extends JWTPayload {
  principal?: string;
  icLabel?: string;
  app?: {
    id?: string;
    apiBaseUrl?: string;
    installationId?: string;
  };
  context?: {
    cloudId?: string;
    accountId?: string;
  };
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
  const apiBaseUrl = claims.app?.apiBaseUrl ?? "";
  const installationId = claims.app?.installationId ?? "";
  const cloudId = claims.context?.cloudId ?? "";
  const userAccountId = claims.principal ?? claims.context?.accountId ?? "";
  const icLabel = claims.icLabel;

  if (!appId || appId !== expectedAppId) {
    throw new Error("App ID mismatch");
  }

  if (!cloudId || !apiBaseUrl) {
    throw new Error("Missing tenant context in FIT");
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
