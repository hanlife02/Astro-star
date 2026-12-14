import type { APIContext } from "astro";
import {
  getMomentClientKey,
  getMomentSettings,
  isTrustedMomentOrigin,
  readMomentBearerToken,
  readMomentSessionToken,
} from "./settings";
import { getMomentStore, type MomentStore } from "./store";

export function jsonReply(
  data: object,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return Response.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...extraHeaders,
    },
  });
}

export async function readBoundedBytes(
  request: Request,
  maxBytes: number,
): Promise<Buffer | "too-large" | null> {
  const declaredLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    return "too-large";
  }

  const reader = request.body?.getReader();
  if (!reader) return null;

  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks);
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return "too-large";
    }
    chunks.push(value);
  }
}

export async function readBoundedFormData(
  request: Request,
  maxBytes: number,
): Promise<FormData | "too-large" | null> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("multipart/form-data")) {
    return null;
  }

  const rawBytes = await readBoundedBytes(request, maxBytes);
  if (rawBytes === "too-large" || rawBytes === null) {
    return rawBytes;
  }

  try {
    const synthetic = new Request(request.url, {
      method: request.method,
      headers: { "content-type": contentType },
      body: new Uint8Array(rawBytes),
    });
    return await synthetic.formData();
  } catch {
    return null;
  }
}

export function requireAuthenticatedMomentRead(
  context: Pick<APIContext, "request">,
):
  | {
      ok: true;
      store: MomentStore;
      sessionToken: string;
      settings: ReturnType<typeof getMomentSettings>;
    }
  | { ok: false; response: Response } {
  const store = getMomentStore();
  const sessionToken = readMomentSessionToken(context.request);
  const session = store.getSession(sessionToken);
  if (!sessionToken || !session) {
    return {
      ok: false,
      response: jsonReply(
        {
          message:
            "Authentication required. Please verify with Touch ID / Face ID.",
        },
        401,
      ),
    };
  }

  return {
    ok: true,
    store,
    sessionToken,
    settings: getMomentSettings(),
  };
}

export function requireAuthenticatedMomentWrite(
  context: Pick<APIContext, "request">,
):
  | {
      ok: true;
      store: MomentStore;
      sessionToken: string;
      settings: ReturnType<typeof getMomentSettings>;
    }
  | { ok: false; response: Response } {
  const { request } = context;
  if (!isTrustedMomentOrigin(request)) {
    return {
      ok: false,
      response: jsonReply({ message: "Untrusted request origin." }, 403),
    };
  }

  const store = getMomentStore();
  const sessionToken = readMomentSessionToken(request);
  const session = store.getSession(sessionToken);
  if (!sessionToken || !session) {
    return {
      ok: false,
      response: jsonReply(
        { message: "Authentication required. Please verify with Face ID." },
        401,
      ),
    };
  }

  const csrfHeader = request.headers.get("x-moment-csrf");
  if (!store.verifySessionCsrf(sessionToken, csrfHeader)) {
    return {
      ok: false,
      response: jsonReply({ message: "Invalid CSRF token." }, 403),
    };
  }

  return {
    ok: true,
    store,
    sessionToken,
    settings: getMomentSettings(),
  };
}

/**
 * Authorize Moment photo uploads from either:
 * 1. An authenticated Passkey browser session (Origin + Cookie + CSRF), or
 * 2. A personal Bearer API Token (e.g. iOS Shortcuts Share Sheet).
 */
export function requireAuthenticatedMomentUpload(
  context: Pick<APIContext, "request" | "clientAddress">,
):
  | {
      ok: true;
      mode: "session" | "api-token";
      store: MomentStore;
      settings: ReturnType<typeof getMomentSettings>;
    }
  | { ok: false; response: Response } {
  const bearer = readMomentBearerToken(context.request);
  if (bearer) {
    const store = getMomentStore();
    const clientKey = getMomentClientKey(context);
    if (store.isRateLimited(clientKey)) {
      return {
        ok: false,
        response: jsonReply(
          {
            message:
              "Too many failed authentication attempts. Try again later.",
          },
          429,
        ),
      };
    }

    const tokenRow = store.verifyApiToken(bearer);
    if (!tokenRow) {
      store.recordAuthFailure(clientKey);
      return {
        ok: false,
        response: jsonReply(
          { message: "Invalid or revoked Shortcut API token." },
          401,
        ),
      };
    }

    store.clearAuthFailures(clientKey);
    return {
      ok: true,
      mode: "api-token",
      store,
      settings: getMomentSettings(),
    };
  }

  const sessionAuth = requireAuthenticatedMomentWrite(context);
  if (!sessionAuth.ok) return sessionAuth;
  return {
    ok: true,
    mode: "session",
    store: sessionAuth.store,
    settings: sessionAuth.settings,
  };
}
