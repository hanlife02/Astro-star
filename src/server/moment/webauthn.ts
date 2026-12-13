import {
  createHash,
  createPublicKey,
  randomBytes,
  timingSafeEqual,
  verify as cryptoVerify,
} from "node:crypto";
import { decodeCbor, decodeCborItem } from "./cbor";

export type WebAuthnCoseAlg = -7 | -257; // -7: ES256 (P-256), -257: RS256

export interface WebAuthnRegistrationCredentialInput {
  id: string;
  rawId: string;
  type: string;
  response: {
    clientDataJSON: string;
    attestationObject: string;
  };
}

export interface WebAuthnAssertionCredentialInput {
  id: string;
  rawId: string;
  type: string;
  response: {
    clientDataJSON: string;
    authenticatorData: string;
    signature: string;
    userHandle?: string | null;
  };
}

export interface VerifiedRegistrationResult {
  credentialId: string;
  publicKeyPem: string;
  algorithm: WebAuthnCoseAlg;
  signCount: number;
}

export interface StoredPasskeyCredential {
  credentialId: string;
  publicKeyPem: string;
  algorithm: WebAuthnCoseAlg;
  signCount: number;
}

const FLAG_UP = 0x01; // User Present
const FLAG_UV = 0x04; // User Verified (Face ID / Touch ID / PIN)
const FLAG_AT = 0x40; // Attested Credential Data included

function sha256(data: Uint8Array | string): Buffer {
  return createHash("sha256").update(data).digest();
}

function isBase64Url(value: string): boolean {
  return /^[A-Za-z0-9_-]+$/.test(value);
}

function fromBase64Url(value: string, label: string): Buffer {
  if (!value || typeof value !== "string" || !isBase64Url(value)) {
    throw new Error(`Invalid base64url field: ${label}`);
  }
  return Buffer.from(value, "base64url");
}

function verifyClientData(
  clientDataBase64Url: string,
  expectedType: "webauthn.create" | "webauthn.get",
  expectedChallenge: string,
  expectedOrigin: string,
): Buffer {
  const rawBytes = fromBase64Url(clientDataBase64Url, "clientDataJSON");
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBytes.toString("utf8"));
  } catch {
    throw new Error("Malformed clientDataJSON");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Invalid clientDataJSON structure");
  }
  const record = parsed as Record<string, unknown>;
  if (record.type !== expectedType) {
    throw new Error(
      `Unexpected WebAuthn ceremony type: ${String(record.type)}`,
    );
  }
  if (
    typeof record.challenge !== "string" ||
    record.challenge !== expectedChallenge
  ) {
    throw new Error("WebAuthn challenge mismatch");
  }
  if (typeof record.origin !== "string" || record.origin !== expectedOrigin) {
    throw new Error(
      `WebAuthn origin mismatch: expected ${expectedOrigin}, got ${String(record.origin)}`,
    );
  }
  if (record.crossOrigin === true) {
    throw new Error("Cross-origin WebAuthn ceremonies are not permitted");
  }

  return rawBytes;
}

function coseKeyToSpkiPem(coseMap: Map<unknown, unknown>): {
  publicKeyPem: string;
  algorithm: WebAuthnCoseAlg;
} {
  const kty = coseMap.get(1);
  const alg = coseMap.get(3);

  // COSE EC2 (kty = 2), ES256 (alg = -7), P-256 (crv = 1)
  if (kty === 2 && alg === -7) {
    const crv = coseMap.get(-1);
    const x = coseMap.get(-2);
    const y = coseMap.get(-3);
    if (
      crv !== 1 ||
      !(x instanceof Uint8Array) ||
      !(y instanceof Uint8Array) ||
      x.byteLength !== 32 ||
      y.byteLength !== 32
    ) {
      throw new Error("Invalid P-256 COSE public key parameters");
    }
    const keyObject = createPublicKey({
      key: {
        kty: "EC",
        crv: "P-256",
        x: Buffer.from(x).toString("base64url"),
        y: Buffer.from(y).toString("base64url"),
      },
      format: "jwk",
    });
    return {
      publicKeyPem: keyObject
        .export({ type: "spki", format: "pem" })
        .toString(),
      algorithm: -7,
    };
  }

  // COSE RSA (kty = 3), RS256 (alg = -257)
  if (kty === 3 && alg === -257) {
    const n = coseMap.get(-1);
    const e = coseMap.get(-2);
    if (
      !(n instanceof Uint8Array) ||
      !(e instanceof Uint8Array) ||
      n.byteLength < 256 ||
      e.byteLength < 1
    ) {
      throw new Error("Invalid RS256 COSE public key parameters");
    }
    const keyObject = createPublicKey({
      key: {
        kty: "RSA",
        n: Buffer.from(n).toString("base64url"),
        e: Buffer.from(e).toString("base64url"),
      },
      format: "jwk",
    });
    return {
      publicKeyPem: keyObject
        .export({ type: "spki", format: "pem" })
        .toString(),
      algorithm: -257,
    };
  }

  throw new Error(
    `Unsupported COSE key type (${String(kty)}) or alg (${String(alg)})`,
  );
}

export function createWebAuthnChallenge(): string {
  return randomBytes(32).toString("base64url");
}

export function buildRegistrationOptions(params: {
  challenge: string;
  rpId: string;
  rpName: string;
  ownerDisplayName: string;
  existingCredentialIds: readonly string[];
}) {
  // Deterministic 32-byte user handle scoped to rpId for the single site owner
  const ownerUserId = sha256(`astro-star:moment-owner:${params.rpId}`).toString(
    "base64url",
  );

  return {
    challenge: params.challenge,
    rp: {
      id: params.rpId,
      name: params.rpName,
    },
    user: {
      id: ownerUserId,
      name: "owner",
      displayName: params.ownerDisplayName || "Site Owner",
    },
    pubKeyCredParams: [
      { type: "public-key" as const, alg: -7 },
      { type: "public-key" as const, alg: -257 },
    ],
    excludeCredentials: params.existingCredentialIds.map((id) => ({
      type: "public-key" as const,
      id,
    })),
    authenticatorSelection: {
      residentKey: "preferred" as const,
      userVerification: "required" as const,
    },
    timeout: 60_000,
    attestation: "none" as const,
  };
}

export function buildAuthenticationOptions(params: {
  challenge: string;
  rpId: string;
  allowedCredentialIds: readonly string[];
}) {
  return {
    challenge: params.challenge,
    rpId: params.rpId,
    allowCredentials: params.allowedCredentialIds.map((id) => ({
      type: "public-key" as const,
      id,
    })),
    userVerification: "required" as const,
    timeout: 60_000,
  };
}

export function verifyRegistrationResponse(params: {
  credential: WebAuthnRegistrationCredentialInput;
  expectedChallenge: string;
  expectedOrigin: string;
  expectedRpId: string;
}): VerifiedRegistrationResult {
  const { credential, expectedChallenge, expectedOrigin, expectedRpId } =
    params;
  if (credential?.type !== "public-key") {
    throw new Error("Credential type must be public-key");
  }

  verifyClientData(
    credential.response?.clientDataJSON,
    "webauthn.create",
    expectedChallenge,
    expectedOrigin,
  );

  const rawIdBuf = fromBase64Url(credential.rawId, "rawId");
  const attestationBuf = fromBase64Url(
    credential.response?.attestationObject,
    "attestationObject",
  );

  const attestationDecoded = decodeCbor(attestationBuf);
  if (!(attestationDecoded instanceof Map)) {
    throw new Error("Invalid CBOR attestationObject");
  }

  const authData = attestationDecoded.get("authData");
  if (!(authData instanceof Uint8Array) || authData.byteLength < 55) {
    throw new Error("Invalid or truncated authenticatorData");
  }

  const rpIdHash = authData.subarray(0, 32);
  const expectedRpIdHash = sha256(expectedRpId);
  if (!timingSafeEqual(rpIdHash, expectedRpIdHash)) {
    throw new Error("Authenticator rpIdHash mismatch");
  }

  const flags = authData[32];
  if ((flags & FLAG_UP) === 0) {
    throw new Error("Authenticator did not assert User Presence (UP)");
  }
  if ((flags & FLAG_UV) === 0) {
    throw new Error("Biometric / User Verification (UV) is required");
  }
  if ((flags & FLAG_AT) === 0) {
    throw new Error("Attested credential data missing from registration");
  }

  const authView = new DataView(
    authData.buffer,
    authData.byteOffset,
    authData.byteLength,
  );
  const signCount = authView.getUint32(33, false);
  const credIdLength = authView.getUint16(53, false);

  if (
    credIdLength < 16 ||
    credIdLength > 1024 ||
    55 + credIdLength >= authData.byteLength
  ) {
    throw new Error("Invalid attested credentialId length");
  }

  const credIdBytes = authData.subarray(55, 55 + credIdLength);
  if (
    credIdBytes.byteLength !== rawIdBuf.byteLength ||
    !timingSafeEqual(credIdBytes, rawIdBuf)
  ) {
    throw new Error("Attested credentialId does not match outer rawId");
  }

  // Decode COSE_Key while tolerating optional trailing extension CBOR (ED flag 0x80)
  const coseKeyDecoded = decodeCborItem(authData, 55 + credIdLength);
  if (!(coseKeyDecoded.value instanceof Map)) {
    throw new Error("Invalid COSE public key map");
  }

  const { publicKeyPem, algorithm } = coseKeyToSpkiPem(coseKeyDecoded.value);

  return {
    credentialId: Buffer.from(credIdBytes).toString("base64url"),
    publicKeyPem,
    algorithm,
    signCount,
  };
}

export function verifyAuthenticationResponse(params: {
  credential: WebAuthnAssertionCredentialInput;
  storedPasskey: StoredPasskeyCredential;
  expectedChallenge: string;
  expectedOrigin: string;
  expectedRpId: string;
}): { newSignCount: number } {
  const {
    credential,
    storedPasskey,
    expectedChallenge,
    expectedOrigin,
    expectedRpId,
  } = params;

  if (credential?.type !== "public-key") {
    throw new Error("Credential type must be public-key");
  }

  const rawIdBuf = fromBase64Url(credential.rawId, "rawId");
  const expectedIdBuf = fromBase64Url(
    storedPasskey.credentialId,
    "storedPasskey.credentialId",
  );
  if (
    rawIdBuf.byteLength !== expectedIdBuf.byteLength ||
    !timingSafeEqual(rawIdBuf, expectedIdBuf)
  ) {
    throw new Error("Credential ID mismatch");
  }

  const clientDataRaw = verifyClientData(
    credential.response?.clientDataJSON,
    "webauthn.get",
    expectedChallenge,
    expectedOrigin,
  );

  const authData = fromBase64Url(
    credential.response?.authenticatorData,
    "authenticatorData",
  );
  if (authData.byteLength < 37) {
    throw new Error("Truncated authenticatorData");
  }

  const rpIdHash = authData.subarray(0, 32);
  const expectedRpIdHash = sha256(expectedRpId);
  if (!timingSafeEqual(rpIdHash, expectedRpIdHash)) {
    throw new Error("Authenticator rpIdHash mismatch");
  }

  const flags = authData[32];
  if ((flags & FLAG_UP) === 0) {
    throw new Error("Authenticator did not assert User Presence (UP)");
  }
  if ((flags & FLAG_UV) === 0) {
    throw new Error("Biometric / User Verification (UV) is required");
  }

  const authView = new DataView(
    authData.buffer,
    authData.byteOffset,
    authData.byteLength,
  );
  const newSignCount = authView.getUint32(33, false);

  // Synced iCloud Keychain Passkeys report signCount = 0 on every assertion.
  // Enforce monotonic progression whenever either counter is non-zero.
  if (storedPasskey.signCount > 0 || newSignCount > 0) {
    if (newSignCount <= storedPasskey.signCount) {
      throw new Error("Authenticator signature counter regression detected");
    }
  }

  const signature = fromBase64Url(credential.response?.signature, "signature");
  const clientDataHash = sha256(clientDataRaw);
  const signedPayload = Buffer.concat([authData, clientDataHash]);

  const valid =
    storedPasskey.algorithm === -7
      ? cryptoVerify(
          "sha256",
          signedPayload,
          { key: storedPasskey.publicKeyPem, dsaEncoding: "der" },
          signature,
        )
      : cryptoVerify(
          "RSA-SHA256",
          signedPayload,
          storedPasskey.publicKeyPem,
          signature,
        );

  if (!valid) {
    throw new Error("Invalid WebAuthn cryptographic signature");
  }

  return { newSignCount };
}
