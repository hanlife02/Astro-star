import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { getMomentSettings, MOMENT_SESSION_MAX_AGE_SECONDS } from "./settings";
import type { WebAuthnCoseAlg } from "./webauthn";

export interface StoredPasskeyRow {
  credentialId: string;
  publicKeyPem: string;
  algorithm: WebAuthnCoseAlg;
  signCount: number;
  label: string;
  createdAt: number;
  lastUsedAt: number;
}

export interface StoredChallengeRow {
  challenge: string;
  purpose: "register" | "login";
  rpId: string;
  origin: string;
  expiresAt: number;
}

export interface StoredApiTokenRow {
  id: string;
  label: string;
  createdAt: number;
  lastUsedAt: number;
}

export interface MomentMediaVariant {
  width: number;
  filename: string;
}

export interface StoredUploadedMomentEntry {
  id: string;
  title: string;
  alt: string;
  caption: string;
  takenAtMs: number;
  hasTime: boolean;
  createdAtMs: number;
  location: string;
  coordinates: string;
  latitude: number | null;
  longitude: number | null;
  altitude: string;
  device: string;
  lens: string;
  iso: string;
  focalLength: string;
  ev: string;
  aperture: string;
  shutter: string;
  dimensions: string;
  megapixels: string;
  format: string;
  fileSize: string;
  colorSpace: string;
  hdr: boolean;
  livePhoto: boolean;
  liveVideoFilename: string;
  raw: boolean;
  mode: string;
  album: string;
  featured: boolean;
  aspect: "auto" | "landscape" | "portrait" | "square" | "wide";
  displayWidth: number;
  displayHeight: number;
  variants: MomentMediaVariant[];
}

export interface InsertUploadedMomentInput extends Omit<
  StoredUploadedMomentEntry,
  "createdAtMs" | "liveVideoFilename"
> {
  createdAtMs?: number;
  liveVideoFilename?: string;
}

export interface UpdateUploadedMomentPatch {
  title?: string;
  alt?: string;
  caption?: string;
  takenAtMs?: number;
  hasTime?: boolean;
  location?: string;
  coordinates?: string;
  altitude?: string;
  device?: string;
  lens?: string;
  iso?: string;
  focalLength?: string;
  ev?: string;
  aperture?: string;
  shutter?: string;
  format?: string;
  colorSpace?: string;
  hdr?: boolean;
  livePhoto?: boolean;
  liveVideoFilename?: string;
  raw?: boolean;
  mode?: string;
  album?: string;
  featured?: boolean;
  aspect?: StoredUploadedMomentEntry["aspect"];
}

const CHALLENGE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const RATE_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const MAX_FAILED_AUTH_ATTEMPTS = 8;

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function generateOpaqueToken(): string {
  return randomBytes(32).toString("base64url");
}

export function openMomentStore(dbPath: string) {
  if (dbPath !== ":memory:") {
    mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
    closeSync(openSync(dbPath, "a", 0o600));
  }

  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS moment_passkeys (
      credential_id TEXT PRIMARY KEY,
      public_key_pem TEXT NOT NULL,
      algorithm INTEGER NOT NULL,
      sign_count INTEGER NOT NULL DEFAULT 0,
      label TEXT NOT NULL DEFAULT 'iPhone Face ID',
      created_at INTEGER NOT NULL,
      last_used_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS moment_challenges (
      challenge TEXT PRIMARY KEY,
      purpose TEXT NOT NULL,
      rp_id TEXT NOT NULL,
      origin TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS moment_sessions (
      token_hash TEXT PRIMARY KEY,
      csrf_token TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS moment_auth_failures (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_key TEXT NOT NULL,
      failed_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS moment_auth_failures_client
      ON moment_auth_failures (client_key, failed_at);

    CREATE TABLE IF NOT EXISTS moment_api_tokens (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      label TEXT NOT NULL DEFAULT 'iOS Shortcut',
      created_at INTEGER NOT NULL,
      last_used_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS moment_entries (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      alt TEXT NOT NULL DEFAULT '',
      caption TEXT NOT NULL DEFAULT '',
      taken_at_ms INTEGER NOT NULL,
      has_time INTEGER NOT NULL DEFAULT 1,
      created_at_ms INTEGER NOT NULL,
      location TEXT NOT NULL DEFAULT '',
      coordinates TEXT NOT NULL DEFAULT '',
      latitude REAL,
      longitude REAL,
      altitude TEXT NOT NULL DEFAULT '',
      device TEXT NOT NULL DEFAULT '',
      lens TEXT NOT NULL DEFAULT '',
      iso TEXT NOT NULL DEFAULT '',
      focal_length TEXT NOT NULL DEFAULT '',
      ev TEXT NOT NULL DEFAULT '',
      aperture TEXT NOT NULL DEFAULT '',
      shutter TEXT NOT NULL DEFAULT '',
      dimensions TEXT NOT NULL DEFAULT '',
      megapixels TEXT NOT NULL DEFAULT '',
      format TEXT NOT NULL DEFAULT '',
      file_size TEXT NOT NULL DEFAULT '',
      color_space TEXT NOT NULL DEFAULT '',
      hdr INTEGER NOT NULL DEFAULT 0,
      live_photo INTEGER NOT NULL DEFAULT 0,
      live_video_filename TEXT NOT NULL DEFAULT '',
      raw INTEGER NOT NULL DEFAULT 0,
      mode TEXT NOT NULL DEFAULT '',
      album TEXT NOT NULL DEFAULT '',
      featured INTEGER NOT NULL DEFAULT 0,
      aspect TEXT NOT NULL DEFAULT 'auto',
      display_width INTEGER NOT NULL,
      display_height INTEGER NOT NULL,
      variants_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS moment_entries_taken_at
      ON moment_entries (taken_at_ms DESC, created_at_ms DESC);
  `);

  // Safe additive migration for pre-v1.8 databases lacking live_video_filename
  const entryColumns = db
    .prepare("PRAGMA table_info(moment_entries)")
    .all() as Array<{ name: string }>;
  if (!entryColumns.some((col) => col.name === "live_video_filename")) {
    db.exec(
      "ALTER TABLE moment_entries ADD COLUMN live_video_filename TEXT NOT NULL DEFAULT ''",
    );
  }

  return {
    close() {
      db.close();
    },

    isRateLimited(clientKey: string, now = Date.now()): boolean {
      const cutoff = now - RATE_WINDOW_MS;
      db.prepare("DELETE FROM moment_auth_failures WHERE failed_at < ?").run(
        cutoff,
      );
      const row = db
        .prepare(
          "SELECT COUNT(*) AS count FROM moment_auth_failures WHERE client_key = ? AND failed_at >= ?",
        )
        .get(clientKey, cutoff) as { count: number } | undefined;
      return (row?.count ?? 0) >= MAX_FAILED_AUTH_ATTEMPTS;
    },

    recordAuthFailure(clientKey: string, now = Date.now()) {
      db.prepare(
        "INSERT INTO moment_auth_failures (client_key, failed_at) VALUES (?, ?)",
      ).run(clientKey, now);
    },

    clearAuthFailures(clientKey: string) {
      db.prepare("DELETE FROM moment_auth_failures WHERE client_key = ?").run(
        clientKey,
      );
    },

    listPasskeys(): StoredPasskeyRow[] {
      const rows = db
        .prepare(
          `SELECT credential_id, public_key_pem, algorithm, sign_count, label, created_at, last_used_at
           FROM moment_passkeys
           ORDER BY created_at ASC`,
        )
        .all() as Array<{
        credential_id: string;
        public_key_pem: string;
        algorithm: number;
        sign_count: number;
        label: string;
        created_at: number;
        last_used_at: number;
      }>;

      return rows.map((row) => ({
        credentialId: row.credential_id,
        publicKeyPem: row.public_key_pem,
        algorithm: row.algorithm as WebAuthnCoseAlg,
        signCount: row.sign_count,
        label: row.label,
        createdAt: row.created_at,
        lastUsedAt: row.last_used_at,
      }));
    },

    getPasskey(credentialId: string): StoredPasskeyRow | null {
      const row = db
        .prepare(
          `SELECT credential_id, public_key_pem, algorithm, sign_count, label, created_at, last_used_at
           FROM moment_passkeys
           WHERE credential_id = ?`,
        )
        .get(credentialId) as
        | {
            credential_id: string;
            public_key_pem: string;
            algorithm: number;
            sign_count: number;
            label: string;
            created_at: number;
            last_used_at: number;
          }
        | undefined;

      if (!row) return null;
      return {
        credentialId: row.credential_id,
        publicKeyPem: row.public_key_pem,
        algorithm: row.algorithm as WebAuthnCoseAlg,
        signCount: row.sign_count,
        label: row.label,
        createdAt: row.created_at,
        lastUsedAt: row.last_used_at,
      };
    },

    savePasskey(
      input: {
        credentialId: string;
        publicKeyPem: string;
        algorithm: WebAuthnCoseAlg;
        signCount: number;
        label: string;
      },
      now = Date.now(),
    ) {
      db.prepare(
        `INSERT OR REPLACE INTO moment_passkeys
          (credential_id, public_key_pem, algorithm, sign_count, label, created_at, last_used_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        input.credentialId,
        input.publicKeyPem,
        input.algorithm,
        input.signCount,
        input.label.trim().slice(0, 64) || "Passkey",
        now,
        now,
      );
    },

    updatePasskeyUsage(
      credentialId: string,
      newSignCount: number,
      now = Date.now(),
    ) {
      db.prepare(
        `UPDATE moment_passkeys
         SET sign_count = ?, last_used_at = ?
         WHERE credential_id = ?`,
      ).run(newSignCount, now, credentialId);
    },

    deletePasskey(credentialId: string): boolean {
      const res = db
        .prepare("DELETE FROM moment_passkeys WHERE credential_id = ?")
        .run(credentialId);
      return Number(res.changes) > 0;
    },

    saveChallenge(
      input: {
        challenge: string;
        purpose: "register" | "login";
        rpId: string;
        origin: string;
      },
      now = Date.now(),
    ) {
      db.prepare("DELETE FROM moment_challenges WHERE expires_at <= ?").run(
        now,
      );
      db.prepare(
        `INSERT INTO moment_challenges (challenge, purpose, rp_id, origin, expires_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(
        input.challenge,
        input.purpose,
        input.rpId,
        input.origin,
        now + CHALLENGE_TTL_MS,
      );
    },

    consumeChallenge(
      challenge: string,
      purpose: "register" | "login",
      now = Date.now(),
    ): StoredChallengeRow | null {
      db.prepare("DELETE FROM moment_challenges WHERE expires_at <= ?").run(
        now,
      );
      const row = db
        .prepare(
          `SELECT challenge, purpose, rp_id, origin, expires_at
           FROM moment_challenges
           WHERE challenge = ? AND purpose = ?`,
        )
        .get(challenge, purpose) as
        | {
            challenge: string;
            purpose: "register" | "login";
            rp_id: string;
            origin: string;
            expires_at: number;
          }
        | undefined;

      if (!row) return null;
      db.prepare("DELETE FROM moment_challenges WHERE challenge = ?").run(
        challenge,
      );
      if (row.expires_at <= now) return null;
      return {
        challenge: row.challenge,
        purpose: row.purpose,
        rpId: row.rp_id,
        origin: row.origin,
        expiresAt: row.expires_at,
      };
    },

    createSession(now = Date.now()): {
      sessionToken: string;
      csrfToken: string;
    } {
      db.prepare("DELETE FROM moment_sessions WHERE expires_at <= ?").run(now);
      const sessionToken = generateOpaqueToken();
      const csrfToken = generateOpaqueToken();
      const expiresAt = now + MOMENT_SESSION_MAX_AGE_SECONDS * 1000;
      db.prepare(
        `INSERT INTO moment_sessions (token_hash, csrf_token, created_at, expires_at)
         VALUES (?, ?, ?, ?)`,
      ).run(hashToken(sessionToken), csrfToken, now, expiresAt);
      return { sessionToken, csrfToken };
    },

    getSession(
      sessionToken: string | null | undefined,
      now = Date.now(),
    ): { csrfToken: string; expiresAt: number } | null {
      if (!sessionToken) return null;
      db.prepare("DELETE FROM moment_sessions WHERE expires_at <= ?").run(now);
      const row = db
        .prepare(
          `SELECT csrf_token, expires_at
           FROM moment_sessions
           WHERE token_hash = ? AND expires_at > ?`,
        )
        .get(hashToken(sessionToken), now) as
        | { csrf_token: string; expires_at: number }
        | undefined;
      if (!row) return null;
      return { csrfToken: row.csrf_token, expiresAt: row.expires_at };
    },

    verifySessionCsrf(
      sessionToken: string | null | undefined,
      providedCsrf: string | null | undefined,
      now = Date.now(),
    ): boolean {
      if (!providedCsrf) return false;
      const session = this.getSession(sessionToken, now);
      if (!session) return false;
      const a = Buffer.from(providedCsrf, "utf8");
      const b = Buffer.from(session.csrfToken, "utf8");
      return a.byteLength === b.byteLength && timingSafeEqual(a, b);
    },

    deleteSession(sessionToken: string | null | undefined) {
      if (!sessionToken) return;
      db.prepare("DELETE FROM moment_sessions WHERE token_hash = ?").run(
        hashToken(sessionToken),
      );
    },

    createApiToken(
      label = "iOS Shortcut",
      now = Date.now(),
    ): { id: string; token: string; label: string; createdAt: number } {
      const id = `tok-${randomBytes(12).toString("hex")}`;
      const token = `mst_${generateOpaqueToken()}`;
      const cleanLabel = label.trim().slice(0, 64) || "iOS Shortcut";
      db.prepare(
        `INSERT INTO moment_api_tokens (id, token_hash, label, created_at, last_used_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(id, hashToken(token), cleanLabel, now, now);
      return { id, token, label: cleanLabel, createdAt: now };
    },

    listApiTokens(): StoredApiTokenRow[] {
      const rows = db
        .prepare(
          `SELECT id, label, created_at, last_used_at
           FROM moment_api_tokens
           ORDER BY created_at DESC`,
        )
        .all() as Array<{
        id: string;
        label: string;
        created_at: number;
        last_used_at: number;
      }>;
      return rows.map((row) => ({
        id: row.id,
        label: row.label,
        createdAt: row.created_at,
        lastUsedAt: row.last_used_at,
      }));
    },

    verifyApiToken(
      rawToken: string | null | undefined,
      now = Date.now(),
    ): StoredApiTokenRow | null {
      if (!rawToken) return null;
      const row = db
        .prepare(
          `SELECT id, label, created_at, last_used_at
           FROM moment_api_tokens
           WHERE token_hash = ?`,
        )
        .get(hashToken(rawToken)) as
        | {
            id: string;
            label: string;
            created_at: number;
            last_used_at: number;
          }
        | undefined;
      if (!row) return null;
      db.prepare(
        "UPDATE moment_api_tokens SET last_used_at = ? WHERE id = ?",
      ).run(now, row.id);
      return {
        id: row.id,
        label: row.label,
        createdAt: row.created_at,
        lastUsedAt: now,
      };
    },

    deleteApiToken(id: string): boolean {
      const res = db
        .prepare("DELETE FROM moment_api_tokens WHERE id = ?")
        .run(id);
      return Number(res.changes) > 0;
    },

    insertEntry(input: InsertUploadedMomentInput, now = Date.now()) {
      const createdAtMs = input.createdAtMs ?? now;
      const liveVideoFilename = input.liveVideoFilename ?? "";
      db.prepare(
        `INSERT INTO moment_entries (
          id, title, alt, caption, taken_at_ms, has_time, created_at_ms,
          location, coordinates, latitude, longitude, altitude,
          device, lens, iso, focal_length, ev, aperture, shutter,
          dimensions, megapixels, format, file_size, color_space,
          hdr, live_photo, live_video_filename, raw, mode, album, featured, aspect,
          display_width, display_height, variants_json
        ) VALUES (
          ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?
        )`,
      ).run(
        input.id,
        input.title,
        input.alt,
        input.caption,
        input.takenAtMs,
        input.hasTime ? 1 : 0,
        createdAtMs,
        input.location,
        input.coordinates,
        input.latitude,
        input.longitude,
        input.altitude,
        input.device,
        input.lens,
        input.iso,
        input.focalLength,
        input.ev,
        input.aperture,
        input.shutter,
        input.dimensions,
        input.megapixels,
        input.format,
        input.fileSize,
        input.colorSpace,
        input.hdr ? 1 : 0,
        input.livePhoto || Boolean(liveVideoFilename) ? 1 : 0,
        liveVideoFilename,
        input.raw ? 1 : 0,
        input.mode,
        input.album,
        input.featured ? 1 : 0,
        input.aspect,
        input.displayWidth,
        input.displayHeight,
        JSON.stringify(input.variants),
      );
    },

    listEntries(): StoredUploadedMomentEntry[] {
      const rows = db
        .prepare(
          `SELECT * FROM moment_entries
           ORDER BY taken_at_ms DESC, created_at_ms DESC`,
        )
        .all() as Array<Record<string, unknown>>;

      return rows.map((row) => ({
        id: String(row.id),
        title: String(row.title),
        alt: String(row.alt ?? ""),
        caption: String(row.caption ?? ""),
        takenAtMs: Number(row.taken_at_ms),
        hasTime: Boolean(row.has_time),
        createdAtMs: Number(row.created_at_ms),
        location: String(row.location ?? ""),
        coordinates: String(row.coordinates ?? ""),
        latitude: typeof row.latitude === "number" ? row.latitude : null,
        longitude: typeof row.longitude === "number" ? row.longitude : null,
        altitude: String(row.altitude ?? ""),
        device: String(row.device ?? ""),
        lens: String(row.lens ?? ""),
        iso: String(row.iso ?? ""),
        focalLength: String(row.focal_length ?? ""),
        ev: String(row.ev ?? ""),
        aperture: String(row.aperture ?? ""),
        shutter: String(row.shutter ?? ""),
        dimensions: String(row.dimensions ?? ""),
        megapixels: String(row.megapixels ?? ""),
        format: String(row.format ?? ""),
        fileSize: String(row.file_size ?? ""),
        colorSpace: String(row.color_space ?? ""),
        hdr: Boolean(row.hdr),
        livePhoto: Boolean(row.live_photo),
        liveVideoFilename: String(row.live_video_filename ?? ""),
        raw: Boolean(row.raw),
        mode: String(row.mode ?? ""),
        album: String(row.album ?? ""),
        featured: Boolean(row.featured),
        aspect: (row.aspect as StoredUploadedMomentEntry["aspect"]) || "auto",
        displayWidth: Number(row.display_width),
        displayHeight: Number(row.display_height),
        variants: JSON.parse(String(row.variants_json || "[]")),
      }));
    },

    getEntry(id: string): StoredUploadedMomentEntry | null {
      const all = this.listEntries();
      return all.find((item) => item.id === id) ?? null;
    },

    updateEntry(
      id: string,
      patch: UpdateUploadedMomentPatch,
    ): {
      previous: StoredUploadedMomentEntry;
      updated: StoredUploadedMomentEntry;
    } | null {
      const previous = this.getEntry(id);
      if (!previous) return null;

      const nextTitle =
        patch.title !== undefined ? patch.title : previous.title;
      const nextAlt = patch.alt !== undefined ? patch.alt : previous.alt;
      const nextCaption =
        patch.caption !== undefined ? patch.caption : previous.caption;
      const nextTakenAtMs =
        patch.takenAtMs !== undefined ? patch.takenAtMs : previous.takenAtMs;
      const nextHasTime =
        patch.hasTime !== undefined ? patch.hasTime : previous.hasTime;
      const nextLocation =
        patch.location !== undefined ? patch.location : previous.location;
      const nextCoordinates =
        patch.coordinates !== undefined
          ? patch.coordinates
          : previous.coordinates;
      const nextAltitude =
        patch.altitude !== undefined ? patch.altitude : previous.altitude;
      const nextDevice =
        patch.device !== undefined ? patch.device : previous.device;
      const nextLens = patch.lens !== undefined ? patch.lens : previous.lens;
      const nextIso = patch.iso !== undefined ? patch.iso : previous.iso;
      const nextFocalLength =
        patch.focalLength !== undefined
          ? patch.focalLength
          : previous.focalLength;
      const nextEv = patch.ev !== undefined ? patch.ev : previous.ev;
      const nextAperture =
        patch.aperture !== undefined ? patch.aperture : previous.aperture;
      const nextShutter =
        patch.shutter !== undefined ? patch.shutter : previous.shutter;
      const nextFormat =
        patch.format !== undefined ? patch.format : previous.format;
      const nextColorSpace =
        patch.colorSpace !== undefined ? patch.colorSpace : previous.colorSpace;
      const nextHdr = patch.hdr !== undefined ? patch.hdr : previous.hdr;
      const nextRaw = patch.raw !== undefined ? patch.raw : previous.raw;
      const nextMode = patch.mode !== undefined ? patch.mode : previous.mode;
      const nextAlbum =
        patch.album !== undefined ? patch.album : previous.album;
      const nextFeatured =
        patch.featured !== undefined ? patch.featured : previous.featured;
      const nextAspect =
        patch.aspect !== undefined ? patch.aspect : previous.aspect;
      const nextLiveVideoFilename =
        patch.liveVideoFilename !== undefined
          ? patch.liveVideoFilename
          : previous.liveVideoFilename;
      const nextLivePhoto =
        patch.livePhoto !== undefined
          ? patch.livePhoto || Boolean(nextLiveVideoFilename)
          : previous.livePhoto || Boolean(nextLiveVideoFilename);

      db.prepare(
        `UPDATE moment_entries
         SET title = ?, alt = ?, caption = ?, taken_at_ms = ?, has_time = ?,
             location = ?, coordinates = ?, altitude = ?,
             device = ?, lens = ?, iso = ?, focal_length = ?, ev = ?, aperture = ?, shutter = ?,
             format = ?, color_space = ?, hdr = ?, raw = ?, mode = ?,
             album = ?, featured = ?, aspect = ?,
             live_photo = ?, live_video_filename = ?
         WHERE id = ?`,
      ).run(
        nextTitle,
        nextAlt,
        nextCaption,
        nextTakenAtMs,
        nextHasTime ? 1 : 0,
        nextLocation,
        nextCoordinates,
        nextAltitude,
        nextDevice,
        nextLens,
        nextIso,
        nextFocalLength,
        nextEv,
        nextAperture,
        nextShutter,
        nextFormat,
        nextColorSpace,
        nextHdr ? 1 : 0,
        nextRaw ? 1 : 0,
        nextMode,
        nextAlbum,
        nextFeatured ? 1 : 0,
        nextAspect,
        nextLivePhoto ? 1 : 0,
        nextLiveVideoFilename,
        id,
      );

      const updated = this.getEntry(id);
      if (!updated) return null;
      return { previous, updated };
    },

    deleteEntry(id: string): StoredUploadedMomentEntry | null {
      const existing = this.getEntry(id);
      if (!existing) return null;
      db.prepare("DELETE FROM moment_entries WHERE id = ?").run(id);
      return existing;
    },
  };
}

export type MomentStore = ReturnType<typeof openMomentStore>;

let cachedStore: { path: string; store: MomentStore } | null = null;

export function getMomentStore(): MomentStore {
  const { dbPath } = getMomentSettings();
  if (cachedStore && cachedStore.path === dbPath) {
    return cachedStore.store;
  }
  cachedStore?.store.close();
  const store = openMomentStore(dbPath);
  cachedStore = { path: dbPath, store };
  return store;
}

export function resetMomentStoreCache() {
  cachedStore?.store.close();
  cachedStore = null;
}
