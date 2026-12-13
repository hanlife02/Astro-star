import type { APIContext } from "astro";
import {
  getMomentSettings,
  isTrustedMomentOrigin,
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
