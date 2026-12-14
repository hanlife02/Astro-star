import type { APIRoute } from "astro";
import { site } from "../../../config/site";
import { jsonReply, readBoundedBytes } from "../../../server/moment/http";
import {
  buildMomentSessionCookie,
  getMomentClientKey,
  getMomentSettings,
  isTrustedMomentOrigin,
  matchesMomentSecret,
  readMomentSessionToken,
  resolveWebAuthnRelyingParty,
} from "../../../server/moment/settings";
import { getMomentStore } from "../../../server/moment/store";
import {
  buildAuthenticationOptions,
  buildRegistrationOptions,
  createWebAuthnChallenge,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type WebAuthnAssertionCredentialInput,
  type WebAuthnRegistrationCredentialInput,
} from "../../../server/moment/webauthn";

export const prerender = false;

export const GET: APIRoute = ({ request }) => {
  const settings = getMomentSettings();
  const store = getMomentStore();
  const passkeys = store.listPasskeys();
  const sessionToken = readMomentSessionToken(request);
  const session = store.getSession(sessionToken);

  return jsonReply({
    configured: Boolean(settings.adminSecret) || passkeys.length > 0,
    canBindWithSecret: Boolean(settings.adminSecret),
    hasPasskey: passkeys.length > 0,
    authenticated: Boolean(session),
    csrfToken: session?.csrfToken ?? null,
    passkeys: session
      ? passkeys.map((item) => ({
          credentialId: item.credentialId,
          label: item.label,
          createdAt: item.createdAt,
          lastUsedAt: item.lastUsedAt,
        }))
      : [],
    apiTokens: session ? store.listApiTokens() : [],
  });
};

export const POST: APIRoute = async (context) => {
  const { request } = context;
  if (!isTrustedMomentOrigin(request)) {
    return jsonReply({ message: "Untrusted request origin." }, 403);
  }

  const rawBytes = await readBoundedBytes(request, 16 * 1024);
  if (rawBytes === "too-large") {
    return jsonReply({ message: "Request payload too large." }, 413);
  }
  if (!rawBytes) {
    return jsonReply({ message: "Missing request payload." }, 400);
  }

  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(rawBytes.toString("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return jsonReply({ message: "Invalid JSON payload." }, 400);
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return jsonReply({ message: "Malformed JSON payload." }, 400);
  }

  const action = typeof body.action === "string" ? body.action : "";
  const settings = getMomentSettings();
  const store = getMomentStore();
  const clientKey = getMomentClientKey(context);

  let rpInfo: { rpId: string; origin: string; secureCookie: boolean };
  try {
    rpInfo = resolveWebAuthnRelyingParty(request);
  } catch {
    return jsonReply({ message: "Untrusted Relying Party origin." }, 403);
  }

  const sessionToken = readMomentSessionToken(request);
  const activeSession = store.getSession(sessionToken);
  const csrfHeader = request.headers.get("x-moment-csrf");
  const isSessionAuthorized = Boolean(
    sessionToken &&
    activeSession &&
    store.verifySessionCsrf(sessionToken, csrfHeader),
  );

  if (action === "logout") {
    if (activeSession && !isSessionAuthorized) {
      return jsonReply({ message: "Invalid CSRF token." }, 403);
    }
    store.deleteSession(sessionToken);
    return jsonReply({ authenticated: false }, 200, {
      "Set-Cookie": buildMomentSessionCookie("", rpInfo.secureCookie, 0),
    });
  }

  if (action === "delete-passkey") {
    if (!isSessionAuthorized) {
      return jsonReply({ message: "Authentication required." }, 401);
    }
    const credentialId =
      typeof body.credentialId === "string" ? body.credentialId.trim() : "";
    if (!credentialId) {
      return jsonReply({ message: "Missing credentialId." }, 400);
    }
    const passkeys = store.listPasskeys();
    if (passkeys.length <= 1 && !settings.adminSecret) {
      return jsonReply(
        {
          message:
            "Cannot remove the last Passkey without MOMENT_ADMIN_SECRET configured.",
        },
        400,
      );
    }
    const removed = store.deletePasskey(credentialId);
    if (!removed) {
      return jsonReply({ message: "Passkey not found." }, 404);
    }
    return jsonReply({ ok: true });
  }

  if (action === "create-api-token") {
    if (!isSessionAuthorized) {
      return jsonReply({ message: "Authentication required." }, 401);
    }
    const label =
      typeof body.label === "string" && body.label.trim()
        ? body.label.trim()
        : "iOS Shortcut";
    const created = store.createApiToken(label);
    return jsonReply(
      {
        ok: true,
        id: created.id,
        label: created.label,
        token: created.token,
        createdAt: created.createdAt,
      },
      201,
    );
  }

  if (action === "delete-api-token") {
    if (!isSessionAuthorized) {
      return jsonReply({ message: "Authentication required." }, 401);
    }
    const id = typeof body.id === "string" ? body.id.trim() : "";
    if (!id) {
      return jsonReply({ message: "Missing token id." }, 400);
    }
    const removed = store.deleteApiToken(id);
    if (!removed) {
      return jsonReply({ message: "API token not found." }, 404);
    }
    return jsonReply({ ok: true });
  }

  if (store.isRateLimited(clientKey)) {
    return jsonReply(
      { message: "Too many failed authentication attempts. Try again later." },
      429,
    );
  }

  if (action === "register-options") {
    const setupSecret =
      typeof body.setupSecret === "string" ? body.setupSecret : "";
    const authorizedBySecret = matchesMomentSecret(
      setupSecret,
      settings.adminSecret,
    );

    if (!authorizedBySecret && !isSessionAuthorized) {
      if (!settings.adminSecret && store.listPasskeys().length === 0) {
        return jsonReply(
          {
            message: "MOMENT_ADMIN_SECRET is not configured on the server yet.",
          },
          503,
        );
      }
      store.recordAuthFailure(clientKey);
      return jsonReply({ message: "Invalid admin setup secret." }, 401);
    }

    const challenge = createWebAuthnChallenge();
    store.saveChallenge({
      challenge,
      purpose: "register",
      rpId: rpInfo.rpId,
      origin: rpInfo.origin,
    });

    const existingIds = store.listPasskeys().map((item) => item.credentialId);
    return jsonReply({
      options: buildRegistrationOptions({
        challenge,
        rpId: rpInfo.rpId,
        rpName: site.site.name,
        ownerDisplayName: site.profile.name,
        existingCredentialIds: existingIds,
      }),
    });
  }

  if (action === "register-verify") {
    const setupSecret =
      typeof body.setupSecret === "string" ? body.setupSecret : "";
    const authorizedBySecret = matchesMomentSecret(
      setupSecret,
      settings.adminSecret,
    );

    if (!authorizedBySecret && !isSessionAuthorized) {
      store.recordAuthFailure(clientKey);
      return jsonReply({ message: "Invalid admin setup secret." }, 401);
    }

    const challenge =
      typeof body.challenge === "string" ? body.challenge.trim() : "";
    const consumed = challenge
      ? store.consumeChallenge(challenge, "register")
      : null;
    if (
      !consumed ||
      consumed.rpId !== rpInfo.rpId ||
      consumed.origin !== rpInfo.origin
    ) {
      store.recordAuthFailure(clientKey);
      return jsonReply(
        { message: "Registration challenge expired or invalid." },
        400,
      );
    }

    try {
      const verified = verifyRegistrationResponse({
        credential: body.credential as WebAuthnRegistrationCredentialInput,
        expectedChallenge: consumed.challenge,
        expectedOrigin: consumed.origin,
        expectedRpId: consumed.rpId,
      });

      const label =
        typeof body.label === "string" && body.label.trim()
          ? body.label.trim()
          : "iPhone Face ID";

      store.savePasskey({
        credentialId: verified.credentialId,
        publicKeyPem: verified.publicKeyPem,
        algorithm: verified.algorithm,
        signCount: verified.signCount,
        label,
      });
      store.clearAuthFailures(clientKey);

      const session = store.createSession();
      return jsonReply(
        {
          authenticated: true,
          csrfToken: session.csrfToken,
          label,
        },
        200,
        {
          "Set-Cookie": buildMomentSessionCookie(
            session.sessionToken,
            rpInfo.secureCookie,
          ),
        },
      );
    } catch (error) {
      store.recordAuthFailure(clientKey);
      return jsonReply(
        {
          message:
            error instanceof Error
              ? error.message
              : "Passkey registration verification failed.",
        },
        401,
      );
    }
  }

  if (action === "login-options") {
    const passkeys = store.listPasskeys();
    if (passkeys.length === 0) {
      return jsonReply(
        { message: "No Passkey registered yet. Bind Face ID first." },
        400,
      );
    }

    const challenge = createWebAuthnChallenge();
    store.saveChallenge({
      challenge,
      purpose: "login",
      rpId: rpInfo.rpId,
      origin: rpInfo.origin,
    });

    return jsonReply({
      options: buildAuthenticationOptions({
        challenge,
        rpId: rpInfo.rpId,
        allowedCredentialIds: passkeys.map((item) => item.credentialId),
      }),
    });
  }

  if (action === "login-verify") {
    const challenge =
      typeof body.challenge === "string" ? body.challenge.trim() : "";
    const consumed = challenge
      ? store.consumeChallenge(challenge, "login")
      : null;
    if (
      !consumed ||
      consumed.rpId !== rpInfo.rpId ||
      consumed.origin !== rpInfo.origin
    ) {
      store.recordAuthFailure(clientKey);
      return jsonReply(
        { message: "Sign-in challenge expired or invalid." },
        400,
      );
    }

    const credential = body.credential as
      | WebAuthnAssertionCredentialInput
      | undefined;
    const credentialId =
      typeof credential?.rawId === "string" ? credential.rawId : "";
    const storedPasskey = credentialId ? store.getPasskey(credentialId) : null;
    if (!credential || !storedPasskey) {
      store.recordAuthFailure(clientKey);
      return jsonReply({ message: "Unrecognized Passkey device." }, 401);
    }

    try {
      const { newSignCount } = verifyAuthenticationResponse({
        credential,
        storedPasskey,
        expectedChallenge: consumed.challenge,
        expectedOrigin: consumed.origin,
        expectedRpId: consumed.rpId,
      });

      store.updatePasskeyUsage(storedPasskey.credentialId, newSignCount);
      store.clearAuthFailures(clientKey);

      const session = store.createSession();
      return jsonReply(
        {
          authenticated: true,
          csrfToken: session.csrfToken,
        },
        200,
        {
          "Set-Cookie": buildMomentSessionCookie(
            session.sessionToken,
            rpInfo.secureCookie,
          ),
        },
      );
    } catch (error) {
      store.recordAuthFailure(clientKey);
      return jsonReply(
        {
          message:
            error instanceof Error
              ? error.message
              : "Passkey authentication failed.",
        },
        401,
      );
    }
  }

  return jsonReply({ message: "Unsupported authentication action." }, 400);
};
