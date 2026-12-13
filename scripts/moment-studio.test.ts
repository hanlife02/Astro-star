import assert from "node:assert/strict";
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign as cryptoSign,
} from "node:crypto";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { APIContext } from "astro";
import sharp from "sharp";
import {
  GET as authGet,
  POST as authPost,
} from "../src/pages/api/moment/auth.ts";
import {
  DELETE as entriesDelete,
  POST as entriesPost,
} from "../src/pages/api/moment/entries.ts";
import { POST as inspectPost } from "../src/pages/api/moment/inspect.ts";
import { decodeCbor } from "../src/server/moment/cbor.ts";
import { resetMomentStoreCache } from "../src/server/moment/store.ts";

// Minimal CBOR encoder for crafting authentic WebAuthn registration payloads
function cborHead(major: number, len: number): Buffer {
  const high = major << 5;
  if (len < 24) return Buffer.from([high | len]);
  if (len < 256) return Buffer.from([high | 24, len]);
  if (len < 65536) {
    const b = Buffer.alloc(3);
    b[0] = high | 25;
    b.writeUInt16BE(len, 1);
    return b;
  }
  const b = Buffer.alloc(5);
  b[0] = high | 26;
  b.writeUInt32BE(len, 1);
  return b;
}

function encodeCbor(value: unknown): Buffer {
  if (typeof value === "number" && Number.isInteger(value)) {
    if (value >= 0) return cborHead(0, value);
    return cborHead(1, -1 - value);
  }
  if (typeof value === "boolean") {
    return Buffer.from([0xe0 | (value ? 21 : 20)]);
  }
  if (value === null) {
    return Buffer.from([0xf6]);
  }
  if (value instanceof Uint8Array) {
    return Buffer.concat([cborHead(2, value.byteLength), Buffer.from(value)]);
  }
  if (typeof value === "string") {
    const utf8 = Buffer.from(value, "utf8");
    return Buffer.concat([cborHead(3, utf8.byteLength), utf8]);
  }
  if (Array.isArray(value)) {
    return Buffer.concat([
      cborHead(4, value.length),
      ...value.map((item) => encodeCbor(item)),
    ]);
  }
  if (value instanceof Map) {
    const parts: Buffer[] = [cborHead(5, value.size)];
    for (const [k, v] of value.entries()) {
      parts.push(encodeCbor(k), encodeCbor(v));
    }
    return Buffer.concat(parts);
  }
  throw new TypeError("Unsupported test CBOR value");
}

function buildIphoneExifBuffer(): Buffer {
  const buf = Buffer.alloc(420);
  buf.write("Exif\0\0", 0, "ascii");
  const tiff = buf.subarray(6);
  tiff.write("II", 0, "ascii");
  tiff.writeUInt16LE(0x002a, 2);
  tiff.writeUInt32LE(8, 4);

  let heap = 240;
  const writeAscii = (text: string) => {
    const bytes = Buffer.from(`${text}\0`, "utf8");
    bytes.copy(tiff, heap);
    const offset = heap;
    heap += bytes.length + (bytes.length % 2);
    return { offset, count: bytes.length };
  };
  const writeRational = (num: number, den: number) => {
    const offset = heap;
    tiff.writeUInt32LE(num, heap);
    tiff.writeUInt32LE(den, heap + 4);
    heap += 8;
    return offset;
  };
  const writeEntry = (
    base: number,
    index: number,
    tag: number,
    type: number,
    count: number,
    val: number,
  ) => {
    const pos = base + 2 + index * 12;
    tiff.writeUInt16LE(tag, pos);
    tiff.writeUInt16LE(type, pos + 2);
    tiff.writeUInt32LE(count, pos + 4);
    if (type === 3 && count === 1) tiff.writeUInt16LE(val, pos + 8);
    else tiff.writeUInt32LE(val, pos + 8);
  };

  const exifOffset = 64;
  const gpsOffset = 160;
  tiff.writeUInt16LE(4, 8);
  const make = writeAscii("Apple");
  const model = writeAscii("iPhone 16 Pro");
  writeEntry(8, 0, 0x010f, 2, make.count, make.offset);
  writeEntry(8, 1, 0x0110, 2, model.count, model.offset);
  writeEntry(8, 2, 0x8769, 4, 1, exifOffset);
  writeEntry(8, 3, 0x8825, 4, 1, gpsOffset);

  tiff.writeUInt16LE(5, exifOffset);
  const dt = writeAscii("2026:11:20 16:45:00");
  writeEntry(exifOffset, 0, 0x829a, 5, 1, writeRational(1, 120));
  writeEntry(exifOffset, 1, 0x829d, 5, 1, writeRational(178, 100));
  writeEntry(exifOffset, 2, 0x8827, 3, 1, 64);
  writeEntry(exifOffset, 3, 0x9003, 2, dt.count, dt.offset);
  writeEntry(exifOffset, 4, 0xa405, 3, 1, 24);

  tiff.writeUInt16LE(4, gpsOffset);
  const latTrip = heap;
  writeRational(31, 1);
  writeRational(13, 1);
  writeRational(0, 1);
  const lonTrip = heap;
  writeRational(121, 1);
  writeRational(28, 1);
  writeRational(0, 1);

  tiff.writeUInt16LE(0x0001, gpsOffset + 2);
  tiff.writeUInt16LE(2, gpsOffset + 4);
  tiff.writeUInt32LE(2, gpsOffset + 6);
  tiff.write("N\0", gpsOffset + 10, "ascii");
  writeEntry(gpsOffset, 1, 0x0002, 5, 3, latTrip);

  const lonRefPos = gpsOffset + 2 + 24;
  tiff.writeUInt16LE(0x0003, lonRefPos);
  tiff.writeUInt16LE(2, lonRefPos + 2);
  tiff.writeUInt32LE(2, lonRefPos + 4);
  tiff.write("E\0", lonRefPos + 8, "ascii");
  writeEntry(gpsOffset, 3, 0x0004, 5, 3, lonTrip);

  return buf;
}

function makeApiContext(
  request: Request,
  clientAddress = "203.0.113.10",
  params: Record<string, string> = {},
): APIContext {
  return {
    request,
    clientAddress,
    params,
    url: new URL(request.url),
  } as unknown as APIContext;
}

function setupMomentEnv(
  t: TestContext,
  secret = "super-secret-setup-key-2026",
) {
  const dir = mkdtempSync(join(tmpdir(), "astro-star-moment-studio-"));
  const prevDir = process.env.MOMENT_DATA_DIR;
  const prevSecret = process.env.MOMENT_ADMIN_SECRET;
  process.env.MOMENT_DATA_DIR = dir;
  process.env.MOMENT_ADMIN_SECRET = secret;
  resetMomentStoreCache();

  t.after(() => {
    resetMomentStoreCache();
    if (prevDir === undefined) delete process.env.MOMENT_DATA_DIR;
    else process.env.MOMENT_DATA_DIR = prevDir;
    if (prevSecret === undefined) delete process.env.MOMENT_ADMIN_SECRET;
    else process.env.MOMENT_ADMIN_SECRET = prevSecret;
    rmSync(dir, { recursive: true, force: true });
  });

  return dir;
}

test("CBOR decoder round-trips nested maps with negative COSE integer keys", () => {
  const map = new Map<unknown, unknown>([
    [1, 2],
    [3, -7],
    [-1, 1],
    [-2, new Uint8Array([10, 20, 30])],
    ["rk", true],
  ]);
  const encoded = encodeCbor(map);
  const decoded = decodeCbor(encoded) as Map<unknown, unknown>;
  assert.equal(decoded.get(1), 2);
  assert.equal(decoded.get(3), -7);
  assert.equal(decoded.get(-1), 1);
  assert.deepEqual(Array.from(decoded.get(-2) as Uint8Array), [10, 20, 30]);
  assert.equal(decoded.get("rk"), true);
});

test("Face ID Passkey WebAuthn registration + login + photo inspect + privacy-first upload + delete flow", async (t) => {
  const dataDir = setupMomentEnv(t, "ethan-iphone-setup-secret");
  const origin = "http://localhost:4321";

  // 1. Initial auth status: configured via secret, no Passkey yet
  const status0 = await (
    await authGet(makeApiContext(new Request(`${origin}/api/moment/auth`)))
  ).json();
  assert.equal(status0.configured, true);
  assert.equal(status0.hasPasskey, false);
  assert.equal(status0.authenticated, false);

  // 2. Wrong setup secret returns 401; untrusted origin returns 403
  const badOriginRes = await authPost(
    makeApiContext(
      new Request(`${origin}/api/moment/auth`, {
        method: "POST",
        headers: {
          Origin: "https://evil.example.net",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          action: "register-options",
          setupSecret: "ethan-iphone-setup-secret",
        }),
      }),
    ),
  );
  assert.equal(badOriginRes.status, 403);

  const badSecretRes = await authPost(
    makeApiContext(
      new Request(`${origin}/api/moment/auth`, {
        method: "POST",
        headers: {
          Origin: origin,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          action: "register-options",
          setupSecret: "wrong-secret",
        }),
      }),
      "198.51.100.77",
    ),
  );
  assert.equal(badSecretRes.status, 401);

  // 3. Valid setup secret obtains registration challenge
  const regOptRes = await authPost(
    makeApiContext(
      new Request(`${origin}/api/moment/auth`, {
        method: "POST",
        headers: {
          Origin: origin,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          action: "register-options",
          setupSecret: "ethan-iphone-setup-secret",
        }),
      }),
    ),
  );
  assert.equal(regOptRes.status, 200);
  const { options: regOptions } = await regOptRes.json();
  assert.equal(regOptions.rp.id, "localhost");

  // Simulate iPhone Face ID P-256 authenticator with iCloud Keychain signCount=0 & credProps extension
  const { publicKey, privateKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const jwk = publicKey.export({ format: "jwk" });
  const xBytes = Buffer.from(jwk.x!, "base64url");
  const yBytes = Buffer.from(jwk.y!, "base64url");
  const credentialId = randomBytes(20);
  const credentialIdB64 = credentialId.toString("base64url");

  const rpIdHash = createHash("sha256").update("localhost").digest();
  const regFlags = Buffer.from([0x01 | 0x04 | 0x40 | 0x80]); // UP + UV + AT + ED
  const signCountZero = Buffer.alloc(4, 0);
  const aaguid = Buffer.alloc(16, 0);
  const credLen = Buffer.alloc(2);
  credLen.writeUInt16BE(credentialId.byteLength, 0);

  const coseKey = encodeCbor(
    new Map<unknown, unknown>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, xBytes],
      [-3, yBytes],
    ]),
  );
  const extensionsCbor = encodeCbor(
    new Map<unknown, unknown>([
      ["credProps", new Map<unknown, unknown>([["rk", true]])],
    ]),
  );

  const regAuthData = Buffer.concat([
    rpIdHash,
    regFlags,
    signCountZero,
    aaguid,
    credLen,
    credentialId,
    coseKey,
    extensionsCbor,
  ]);

  const attestationObject = encodeCbor(
    new Map<unknown, unknown>([
      ["fmt", "none"],
      ["attStmt", new Map()],
      ["authData", regAuthData],
    ]),
  );

  const regClientData = Buffer.from(
    JSON.stringify({
      type: "webauthn.create",
      challenge: regOptions.challenge,
      origin,
      crossOrigin: false,
    }),
    "utf8",
  );

  const regVerifyRes = await authPost(
    makeApiContext(
      new Request(`${origin}/api/moment/auth`, {
        method: "POST",
        headers: {
          Origin: origin,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          action: "register-verify",
          setupSecret: "ethan-iphone-setup-secret",
          challenge: regOptions.challenge,
          label: "Ethan iPhone 16 Pro",
          credential: {
            id: credentialIdB64,
            rawId: credentialIdB64,
            type: "public-key",
            response: {
              clientDataJSON: regClientData.toString("base64url"),
              attestationObject: attestationObject.toString("base64url"),
            },
          },
        }),
      }),
    ),
  );
  assert.equal(regVerifyRes.status, 200);
  const setCookie1 = regVerifyRes.headers.get("set-cookie") ?? "";
  assert.match(setCookie1, /moment_admin_session=/);
  assert.match(setCookie1, /HttpOnly/);
  assert.match(setCookie1, /SameSite=Strict/);

  // Replaying the consumed challenge fails closed
  const replayRes = await authPost(
    makeApiContext(
      new Request(`${origin}/api/moment/auth`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "register-verify",
          setupSecret: "ethan-iphone-setup-secret",
          challenge: regOptions.challenge,
          credential: {
            id: credentialIdB64,
            rawId: credentialIdB64,
            type: "public-key",
            response: {},
          },
        }),
      }),
    ),
  );
  assert.equal(replayRes.status, 400);

  // 4. Subsequent Face ID Login without setup secret (1-tap WebAuthn assertion, iCloud signCount 0 -> 0)
  const loginOptRes = await authPost(
    makeApiContext(
      new Request(`${origin}/api/moment/auth`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "login-options" }),
      }),
    ),
  );
  assert.equal(loginOptRes.status, 200);
  const { options: loginOptions } = await loginOptRes.json();
  assert.equal(loginOptions.allowCredentials[0].id, credentialIdB64);

  const loginAuthData = Buffer.concat([
    rpIdHash,
    Buffer.from([0x01 | 0x04]), // UP + UV
    Buffer.alloc(4, 0), // iCloud synced Passkey signCount = 0
  ]);
  const loginClientData = Buffer.from(
    JSON.stringify({
      type: "webauthn.get",
      challenge: loginOptions.challenge,
      origin,
    }),
    "utf8",
  );
  const loginClientHash = createHash("sha256").update(loginClientData).digest();
  const assertionSig = cryptoSign(
    "sha256",
    Buffer.concat([loginAuthData, loginClientHash]),
    { key: privateKey, dsaEncoding: "der" },
  );

  const loginVerifyRes = await authPost(
    makeApiContext(
      new Request(`${origin}/api/moment/auth`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "login-verify",
          challenge: loginOptions.challenge,
          credential: {
            id: credentialIdB64,
            rawId: credentialIdB64,
            type: "public-key",
            response: {
              clientDataJSON: loginClientData.toString("base64url"),
              authenticatorData: loginAuthData.toString("base64url"),
              signature: assertionSig.toString("base64url"),
            },
          },
        }),
      }),
    ),
  );
  assert.equal(loginVerifyRes.status, 200);
  const { csrfToken } = await loginVerifyRes.json();
  assert.ok(csrfToken);
  const sessionCookie = (loginVerifyRes.headers.get("set-cookie") ?? "").split(
    ";",
  )[0];

  // 5. Build a real JPEG with embedded Apple iPhone EXIF + GPS and inspect it
  const jpegWithExif = await sharp({
    create: {
      width: 1600,
      height: 1200,
      channels: 3,
      background: { r: 60, g: 90, b: 120 },
    },
  })
    .withExifMerge({
      IFD0: { Make: "Apple", Model: "iPhone 16 Pro" },
    })
    .jpeg()
    .toBuffer();

  // Also test our binary EXIF injection directly for full GPS + exposure tags
  const rawExif = buildIphoneExifBuffer();
  // Inject APP1 Exif segment right after JPEG SOI (0xFFD8)
  const app1Header = Buffer.alloc(4);
  app1Header.writeUInt16BE(0xffe1, 0);
  app1Header.writeUInt16BE(rawExif.byteLength + 2, 2);
  const baseJpeg = await sharp({
    create: {
      width: 1600,
      height: 1200,
      channels: 3,
      background: { r: 60, g: 90, b: 120 },
    },
  })
    .jpeg()
    .toBuffer();
  const fullExifJpeg = Buffer.concat([
    baseJpeg.subarray(0, 2),
    app1Header,
    rawExif,
    baseJpeg.subarray(2),
  ]);
  void jpegWithExif;

  // Unauthenticated upload rejected with 401
  const unauthForm = new FormData();
  unauthForm.set(
    "photo",
    new File([new Uint8Array(fullExifJpeg)], "IMG_2026.JPG", {
      type: "image/jpeg",
    }),
  );
  unauthForm.set("title", "Should Fail");
  const unauthUpload = await entriesPost(
    makeApiContext(
      new Request(`${origin}/api/moment/entries`, {
        method: "POST",
        headers: { Origin: origin },
        body: unauthForm,
      }),
    ),
  );
  assert.equal(unauthUpload.status, 401);

  // Missing CSRF rejected with 403
  const noCsrfUpload = await entriesPost(
    makeApiContext(
      new Request(`${origin}/api/moment/entries`, {
        method: "POST",
        headers: { Origin: origin, Cookie: sessionCookie },
        body: unauthForm,
      }),
    ),
  );
  assert.equal(noCsrfUpload.status, 403);

  // Authenticated EXIF inspection returns Apple Photos metadata & GPS detection
  const inspectForm = new FormData();
  inspectForm.set(
    "photo",
    new File([new Uint8Array(fullExifJpeg)], "IMG_2026.JPG", {
      type: "image/jpeg",
    }),
  );
  const inspectRes = await inspectPost(
    makeApiContext(
      new Request(`${origin}/api/moment/inspect`, {
        method: "POST",
        headers: {
          Origin: origin,
          Cookie: sessionCookie,
          "X-Moment-CSRF": csrfToken,
        },
        body: inspectForm,
      }),
    ),
  );
  assert.equal(inspectRes.status, 200);
  const inspectedJson = await inspectRes.json();
  assert.equal(inspectedJson.device, "Apple iPhone 16 Pro");
  assert.equal(inspectedJson.iso, "ISO 64");
  assert.equal(inspectedJson.focalLength, "24 mm");
  assert.equal(inspectedJson.aperture, "ƒ/1.78");
  assert.equal(inspectedJson.shutter, "1/120 s");
  assert.equal(inspectedJson.hasGps, true);
  assert.match(inspectedJson.coordinates, /31\.2167° N, 121\.4667° E/);

  // 6. Publish photo WITHOUT includeGps -> GPS omitted from DB AND stripped from WebP binaries!
  const publishForm = new FormData();
  publishForm.set(
    "photo",
    new File([new Uint8Array(fullExifJpeg)], "IMG_2026.JPG", {
      type: "image/jpeg",
    }),
  );
  publishForm.set("title", "Bund Evening Walk");
  publishForm.set("location", "Shanghai");
  publishForm.set("hdr", "true");
  publishForm.set("livePhoto", "true");

  const publishRes = await entriesPost(
    makeApiContext(
      new Request(`${origin}/api/moment/entries`, {
        method: "POST",
        headers: {
          Origin: origin,
          Cookie: sessionCookie,
          "X-Moment-CSRF": csrfToken,
        },
        body: publishForm,
      }),
    ),
  );
  assert.equal(publishRes.status, 201);
  const { id: createdId } = await publishRes.json();
  assert.match(createdId, /^up-/);

  const mediaFiles = readdirSync(join(dataDir, "media"));
  assert.ok(mediaFiles.length >= 2);
  for (const file of mediaFiles) {
    const outMeta = await sharp(join(dataDir, "media", file)).metadata();
    assert.equal(
      outMeta.exif,
      undefined,
      `served derivative ${file} must have raw EXIF bytes stripped`,
    );
  }

  // 7. Delete entry removes DB record and cleans up all WebP files on disk
  const delRes = await entriesDelete(
    makeApiContext(
      new Request(`${origin}/api/moment/entries`, {
        method: "DELETE",
        headers: {
          Origin: origin,
          Cookie: sessionCookie,
          "X-Moment-CSRF": csrfToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ id: createdId }),
      }),
    ),
  );
  assert.equal(delRes.status, 200);
  assert.deepEqual(readdirSync(join(dataDir, "media")), []);

  // 8. Brute-force setup secret attempts trigger 429 IP rate limit
  for (let i = 0; i < 8; i += 1) {
    await authPost(
      makeApiContext(
        new Request(`${origin}/api/moment/auth`, {
          method: "POST",
          headers: { Origin: origin, "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "register-options",
            setupSecret: `guess-${i}`,
          }),
        }),
        "198.51.100.250",
      ),
    );
  }
  const throttledRes = await authPost(
    makeApiContext(
      new Request(`${origin}/api/moment/auth`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "register-options",
          setupSecret: "ethan-iphone-setup-secret",
        }),
      }),
      "198.51.100.250",
    ),
  );
  assert.equal(throttledRes.status, 429);
});
