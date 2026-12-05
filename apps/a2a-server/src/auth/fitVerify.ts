import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";

const ATLASSIAN_JWKS_URL = new URL(
  "https://forge.cdn.prod.atlassian-dev.net/.well-known/jwks.json"
);

const jwks = createRemoteJWKSet(ATLASSIAN_JWKS_URL);

export interface VerifiedFitContext {
  cloudId: string;
  userAccountId: string;
  apiBaseUrl: string;
  appId: string;
  installationId: string;
}

interface RawFitClaims extends JWTPayload {
  principal?: string;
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

  if (!appId || appId !== expectedAppId) {
    throw new Error("App ID mismatch");
  }

  if (!cloudId || !apiBaseUrl) {
    throw new Error("Missing tenant context in FIT");
  }

  return {
    cloudId,
    userAccountId: userAccountId || "anonymous",
    apiBaseUrl,
    appId,
    installationId
  };
}
