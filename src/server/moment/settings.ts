import { createHash, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseEnv } from "node:util";
import type { APIContext } from "astro";
import { site } from "../../config/site";

export const MOMENT_SESSION_COOKIE = "moment_admin_session";
export const MOMENT_SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60; // 30 days
export const MOMENT_MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB per photo
export const MOMENT_MAX_VIDEO_BYTES = 25 * 1024 * 1024; // 25 MB per live video
export const MOMENT_MAX_MULTIPART_BYTES = 29 * 1024 * 1024; // Fits under 30m reverse proxy limit

export interface MomentRuntimeSettings {
  adminSecret: string | undefined;
  dataDir: string;
  dbPath: string;
  mediaDir: string;
}

function readLocalDotEnvFallback(): Record<string, string | undefined> {
  const envPath = resolve(".env");
  if (!existsSync(envPath)) return {};
  try {
    return parseEnv(readFileSync(envPath, "utf8"));
  } catch {
    return {};
  }
}

export function getMomentSettings(
  env: NodeJS.ProcessEnv = process.env,
): MomentRuntimeSettings {
  const dotEnv =
    env === process.env &&
    env.MOMENT_ADMIN_SECRET === undefined &&
    env.MOMENT_DATA_DIR === undefined
      ? readLocalDotEnvFallback()
      : {};
  const rawSecret = (
    env.MOMENT_ADMIN_SECRET ?? dotEnv.MOMENT_ADMIN_SECRET
  )?.trim();
  const adminSecret =
    rawSecret && rawSecret.length >= 8 ? rawSecret : undefined;
  const dataDir = resolve(
    (env.MOMENT_DATA_DIR ?? dotEnv.MOMENT_DATA_DIR)?.trim() || ".moments",
  );
  return {
    adminSecret,
    dataDir,
    dbPath: resolve(dataDir, "moments.sqlite"),
    mediaDir: resolve(dataDir, "media"),
  };
}

export function matchesMomentSecret(
  candidate: string | null | undefined,
  expectedSecret: string | undefined,
): boolean {
  if (!candidate || !expectedSecret) return false;
  const a = Buffer.from(candidate.trim(), "utf8");
  const b = Buffer.from(expectedSecret, "utf8");
  return a.byteLength === b.byteLength && timingSafeEqual(a, b);
}

export function getMomentClientKey(
  context: Pick<APIContext, "request" | "clientAddress">,
): string {
  const forwarded = context.request.headers
    .get("x-forwarded-for")
    ?.split(",")[0]
    ?.trim();
  const realIp = context.request.headers.get("x-real-ip")?.trim();
  let directIp: string | undefined;
  try {
    directIp = context.clientAddress?.trim();
  } catch {
    directIp = undefined;
  }
  const raw = (forwarded || realIp || directIp || "local")
    .replace(/^::ffff:/i, "")
    .toLowerCase();
  return createHash("sha256").update(`moment:${raw}`).digest("hex");
}

/**
 * Resolve the trusted WebAuthn Relying Party ID and Origin, allowing only the
 * configured production site origin (or `http://localhost:<port>` during local
 * development/preview).
 */
export function resolveWebAuthnRelyingParty(
  request: Request,
  configuredSiteUrl = site.site.url,
): { rpId: string; origin: string; secureCookie: boolean } {
  const configured = new URL(configuredSiteUrl);
  const requestUrl = new URL(request.url);
  const originHeader = request.headers.get("origin");
  const candidateUrl = (() => {
    if (originHeader) {
      try {
        return new URL(originHeader);
      } catch {
        return null;
      }
    }
    return requestUrl;
  })();

  if (!candidateUrl) {
    throw new Error("Invalid request origin");
  }

  if (
    candidateUrl.hostname === "localhost" &&
    (candidateUrl.protocol === "http:" || candidateUrl.protocol === "https:")
  ) {
    return {
      rpId: "localhost",
      origin: candidateUrl.origin,
      secureCookie: candidateUrl.protocol === "https:",
    };
  }

  if (candidateUrl.origin === configured.origin) {
    return {
      rpId: configured.hostname,
      origin: configured.origin,
      secureCookie: configured.protocol === "https:",
    };
  }

  throw new Error(
    `Untrusted origin for Moment Passkey ceremony: ${candidateUrl.origin}`,
  );
}

export function isTrustedMomentOrigin(
  request: Request,
  configuredSiteUrl = site.site.url,
): boolean {
  const originHeader = request.headers.get("origin");
  if (!originHeader) return false;
  try {
    resolveWebAuthnRelyingParty(request, configuredSiteUrl);
    return true;
  } catch {
    return false;
  }
}

export function readMomentSessionToken(request: Request): string | null {
  const cookieHeader = request.headers.get("cookie");
  if (!cookieHeader) return null;

  for (const part of cookieHeader.split(";")) {
    const eqIndex = part.indexOf("=");
    if (eqIndex < 1) continue;
    const name = part.slice(0, eqIndex).trim();
    if (name !== MOMENT_SESSION_COOKIE) continue;
    const value = part.slice(eqIndex + 1).trim();
    if (/^[A-Za-z0-9_-]{43}$/.test(value)) {
      return value;
    }
  }
  return null;
}

export function readMomentBearerToken(request: Request): string | null {
  const auth = request.headers.get("authorization");
  if (!auth) return null;
  const match = auth.trim().match(/^Bearer\s+([A-Za-z0-9_-]{32,128})$/i);
  return match ? match[1] : null;
}

export function buildMomentSessionCookie(
  token: string,
  secure: boolean,
  maxAgeSeconds = MOMENT_SESSION_MAX_AGE_SECONDS,
): string {
  const attributes = [
    `${MOMENT_SESSION_COOKIE}=${token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
  ];
  if (secure) attributes.push("Secure");
  return attributes.join("; ");
}
