import { randomBytes } from "node:crypto";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Channel } from "./settings";

interface Subscription {
  token: string;
  channel: Channel;
  destination: string;
  confirmed_at: number | null;
  requested_at: number;
}

export interface PublishedPost {
  id: string;
  legacyIds?: string[];
  title: string;
  url: string;
}

interface QueuedDelivery {
  id: number;
  token: string;
  attempts: number;
}

const queues = {
  publication: "deliveries",
  receipt: "subscription_receipts",
} as const;
export type Delivery = QueuedDelivery &
  ({ kind: "publication"; title: string; url: string } | { kind: "receipt" });

const minute = 60_000;
const linkCooldown = 15 * minute;
const confirmationLifetime = 24 * 60 * minute;
const clientRequestLimit = 15;
const globalRequestLimit = 200;
const isToken = (token: string) => /^[a-zA-Z0-9_-]{43}$/.test(token);
const newToken = () => randomBytes(32).toString("base64url");
const normalizeDestination = (channel: Channel, destination: string) =>
  channel === "email" ? destination.toLowerCase() : destination;

export function openSubscriptionStore(path: string) {
  if (path !== ":memory:") {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    closeSync(openSync(path, "a", 0o600));
  }
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS subscriptions (
      token TEXT PRIMARY KEY,
      channel TEXT NOT NULL,
      destination TEXT NOT NULL,
      confirmed_at INTEGER,
      requested_at INTEGER NOT NULL,
      UNIQUE (channel, destination)
    );
    CREATE TABLE IF NOT EXISTS opt_in_requests (
      requested_at INTEGER NOT NULL,
      client_key TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS unsubscribe_link_requests (
      token TEXT PRIMARY KEY REFERENCES subscriptions (token) ON DELETE CASCADE,
      requested_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS publication_baseline (id INTEGER PRIMARY KEY CHECK (id = 1));
    CREATE TABLE IF NOT EXISTS publications (id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS deliveries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      publication_id TEXT NOT NULL REFERENCES publications (id),
      token TEXT NOT NULL REFERENCES subscriptions (token) ON DELETE CASCADE,
      title TEXT NOT NULL,
      url TEXT NOT NULL,
      due_at INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      UNIQUE (publication_id, token)
    );
    CREATE INDEX IF NOT EXISTS deliveries_due ON deliveries (due_at);
    CREATE INDEX IF NOT EXISTS deliveries_subscriber ON deliveries (token);
    CREATE TABLE IF NOT EXISTS subscription_receipts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      token TEXT NOT NULL UNIQUE REFERENCES subscriptions (token) ON DELETE CASCADE,
      due_at INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0
    );
  `);
  const optInColumns = db
    .prepare("PRAGMA table_info(opt_in_requests)")
    .all() as { name: string }[];
  if (!optInColumns.some((column) => column.name === "client_key")) {
    db.exec(
      "ALTER TABLE opt_in_requests ADD COLUMN client_key TEXT NOT NULL DEFAULT ''",
    );
  }
  db.exec(
    "CREATE INDEX IF NOT EXISTS opt_in_requests_client ON opt_in_requests (client_key, requested_at)",
  );

  const previousPending = new Map<
    string,
    { token: string; requested_at: number }
  >();

  function transaction<T>(run: () => T): T {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = run();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  function getSubscription(token: string, now = Date.now()) {
    if (!isToken(token)) return undefined;
    return db
      .prepare(
        "SELECT * FROM subscriptions WHERE token = ? AND (confirmed_at IS NOT NULL OR requested_at > ?)",
      )
      .get(token, now - confirmationLifetime) as Subscription | undefined;
  }

  function findSubscription(channel: Channel, destination: string) {
    return db
      .prepare(
        `
        SELECT * FROM subscriptions
        WHERE channel = ?
          AND (channel != 'email' OR lower(destination) = lower(?))
          AND (channel = 'email' OR destination = ?)
        ORDER BY confirmed_at IS NULL, requested_at DESC
        LIMIT 1
      `,
      )
      .get(channel, destination, destination) as Subscription | undefined;
  }

  function reserveLinkRequest(now: number, clientKey: string) {
    const key = clientKey || "local";
    db.prepare("DELETE FROM opt_in_requests WHERE requested_at <= ?").run(
      now - 60 * minute,
    );
    const clientCount = db
      .prepare(
        "SELECT count(*) AS total FROM opt_in_requests WHERE client_key = ?",
      )
      .get(key) as { total: number | bigint };
    if (Number(clientCount.total) >= clientRequestLimit) return false;
    const globalCount = db
      .prepare("SELECT count(*) AS total FROM opt_in_requests")
      .get() as { total: number | bigint };
    if (Number(globalCount.total) >= globalRequestLimit) return false;
    db.prepare(
      "INSERT INTO opt_in_requests (requested_at, client_key) VALUES (?, ?)",
    ).run(now, key);
    return true;
  }

  function claim(
    kind: Delivery["kind"],
    channels: Channel[],
    now: number,
    token: string | null = null,
  ) {
    const queue = queues[kind];
    return db
      .prepare(
        `
      UPDATE ${queue} SET due_at = ?
      WHERE id = (
        SELECT ${queue}.id FROM ${queue} JOIN subscriptions USING (token)
        WHERE due_at <= ? AND channel IN (SELECT value FROM json_each(?))
        AND (? IS NULL OR token = ?)
        ORDER BY due_at, ${queue}.id LIMIT 1
      )
      RETURNING id, token, attempts, '${kind}' AS kind${kind === "publication" ? ", title, url" : ""}
    `,
      )
      .get(now + 5 * minute, now, JSON.stringify(channels), token, token) as
      | Delivery
      | undefined;
  }

  function completeDelivery(delivery: Delivery) {
    db.prepare(`DELETE FROM ${queues[delivery.kind]} WHERE id = ?`).run(
      delivery.id,
    );
  }

  function requestConfirmation(
    channel: "email" | "bark",
    destination: string,
    now?: number,
  ): { token: string; confirmed: boolean } | undefined;
  function requestConfirmation(
    channel: "email" | "bark",
    destination: string,
    now: number | undefined,
    clientKey: string,
  ):
    | { status: "rate-limited" }
    | { status: "cooldown" }
    | { status: "confirmed"; token: string; confirmed: true }
    | { status: "pending"; token: string; confirmed: false };
  function requestConfirmation(
    channel: "email" | "bark",
    destination: string,
    now = Date.now(),
    clientKey?: string,
  ) {
    const detailed = clientKey !== undefined;
    const normalized = normalizeDestination(channel, destination);
    return transaction(() => {
      if (!reserveLinkRequest(now, clientKey || "local"))
        return detailed ? ({ status: "rate-limited" } as const) : undefined;
      const existing = findSubscription(channel, normalized);
      if (existing?.confirmed_at != null) {
        return detailed
          ? ({
              status: "confirmed",
              token: existing.token,
              confirmed: true,
            } as const)
          : { token: existing.token, confirmed: true };
      }
      if (existing && now - existing.requested_at < linkCooldown)
        return detailed ? ({ status: "cooldown" } as const) : undefined;

      const token = newToken();
      if (existing && existing.requested_at > now - confirmationLifetime) {
        if (previousPending.size >= 256) {
          const oldest = previousPending.keys().next().value;
          if (oldest) previousPending.delete(oldest);
        }
        previousPending.set(token, {
          token: existing.token,
          requested_at: existing.requested_at,
        });
      }
      db.prepare(
        `
        DELETE FROM subscriptions
        WHERE channel = ?
          AND confirmed_at IS NULL
          AND token != ?
          AND (channel != 'email' OR lower(destination) = lower(?))
          AND (channel = 'email' OR destination = ?)
      `,
      ).run(channel, existing?.token ?? "", normalized, normalized);
      if (existing) {
        db.prepare(
          "UPDATE subscriptions SET token = ?, destination = ?, requested_at = ? WHERE token = ?",
        ).run(token, normalized, now, existing.token);
      } else {
        db.prepare(
          "INSERT INTO subscriptions (token, channel, destination, requested_at) VALUES (?, ?, ?, ?)",
        ).run(token, channel, normalized, now);
      }
      return detailed
        ? ({ status: "pending", token, confirmed: false } as const)
        : { token, confirmed: false };
    });
  }

  return {
    close: () => db.close(),
    getSubscription,
    requestConfirmation,
    releaseConfirmationRequest(
      channel: "email" | "bark",
      destination: string,
      token: string,
    ) {
      if (!isToken(token)) return false;
      const normalized = normalizeDestination(channel, destination);
      return transaction(() => {
        const previous = previousPending.get(token);
        previousPending.delete(token);
        if (previous) {
          return (
            db
              .prepare(
                `
                UPDATE subscriptions
                SET token = ?, destination = ?, requested_at = ?
                WHERE token = ?
                  AND channel = ?
                  AND (channel != 'email' OR lower(destination) = lower(?))
                  AND (channel = 'email' OR destination = ?)
                  AND confirmed_at IS NULL
              `,
              )
              .run(
                previous.token,
                normalized,
                previous.requested_at,
                token,
                channel,
                normalized,
                normalized,
              ).changes === 1
          );
        }
        return (
          db
            .prepare(
              `
              DELETE FROM subscriptions
              WHERE token = ?
                AND channel = ?
                AND (channel != 'email' OR lower(destination) = lower(?))
                AND (channel = 'email' OR destination = ?)
                AND confirmed_at IS NULL
            `,
            )
            .run(token, channel, normalized, normalized).changes === 1
        );
      });
    },
    requestUnsubscribeLink(
      channel: "email" | "bark",
      destination: string,
      now = Date.now(),
      clientKey = "local",
    ) {
      const normalized = normalizeDestination(channel, destination);
      return transaction(() => {
        if (!reserveLinkRequest(now, clientKey))
          return { status: "rate-limited" } as const;
        const existing = findSubscription(channel, normalized);
        if (existing?.confirmed_at == null)
          return { status: "inactive" } as const;
        const recent = db
          .prepare(
            "SELECT 1 FROM unsubscribe_link_requests WHERE token = ? AND requested_at > ?",
          )
          .get(existing.token, now - linkCooldown);
        if (recent) return { status: "limited" } as const;
        db.prepare(
          "INSERT OR REPLACE INTO unsubscribe_link_requests (token, requested_at) VALUES (?, ?)",
        ).run(existing.token, now);
        return { status: "ready", token: existing.token } as const;
      });
    },
    releaseUnsubscribeRequest(token: string) {
      if (!isToken(token)) return false;
      return (
        db
          .prepare("DELETE FROM unsubscribe_link_requests WHERE token = ?")
          .run(token).changes === 1
      );
    },
    confirmSubscription(token: string, now = Date.now()) {
      if (!isToken(token)) return false;
      previousPending.delete(token);
      return transaction(() => {
        const updated = db
          .prepare(
            `
          UPDATE subscriptions SET confirmed_at = ?
          WHERE token = ? AND channel IN ('email', 'bark') AND confirmed_at IS NULL AND requested_at > ?
        `,
          )
          .run(now, token, now - confirmationLifetime);
        if (!updated.changes) return false;
        db.prepare(
          "INSERT INTO subscription_receipts (token, due_at) VALUES (?, ?)",
        ).run(token, now);
        return true;
      });
    },
    unsubscribe(token: string) {
      if (!isToken(token)) return false;
      return (
        db
          .prepare(
            "DELETE FROM subscriptions WHERE token = ? AND confirmed_at IS NOT NULL",
          )
          .run(token).changes === 1
      );
    },
    updateTelegramSubscription(
      destination: string,
      subscribe: boolean,
      now = Date.now(),
    ) {
      if (subscribe) {
        return transaction(() => {
          const existing = findSubscription("telegram", destination);
          if (existing)
            return { alreadySubscribed: true, token: existing.token } as const;
          db.prepare(
            `INSERT INTO subscriptions (token, channel, destination, requested_at, confirmed_at)
             VALUES (?, 'telegram', ?, ?, ?)`,
          ).run(newToken(), destination, now, now);
          return { alreadySubscribed: false } as const;
        });
      }
      db.prepare(
        "DELETE FROM subscriptions WHERE channel = 'telegram' AND destination = ?",
      ).run(destination);
    },
    recordPublications(posts: PublishedPost[], now = Date.now()) {
      transaction(() => {
        const isBaseline =
          db
            .prepare("INSERT OR IGNORE INTO publication_baseline VALUES (1)")
            .run().changes === 1;
        db.prepare(
          "DELETE FROM subscriptions WHERE confirmed_at IS NULL AND requested_at <= ?",
        ).run(now - confirmationLifetime);

        const existingPublications = new Set(
          (
            db.prepare("SELECT id FROM publications").all() as { id: string }[]
          ).map((row) => row.id),
        );
        const claimedIds = new Set(
          posts.flatMap((post) => [post.id, ...(post.legacyIds ?? [])]),
        );
        const unclaimedByCanonical = new Map<string, string[]>();
        for (const existingId of existingPublications) {
          if (claimedIds.has(existingId)) continue;
          const firstSlash = existingId.indexOf("/");
          const lastSlash = existingId.lastIndexOf("/");
          if (firstSlash > 0 && lastSlash > firstSlash) {
            const slug = existingId
              .slice(lastSlash + 1)
              .replace(/\.(md|mdx)$/i, "");
            const canonicalId = `${existingId.slice(0, firstSlash)}/${slug}`;
            const list = unclaimedByCanonical.get(canonicalId);
            if (list) list.push(existingId);
            else unclaimedByCanonical.set(canonicalId, [existingId]);
          }
        }

        const insert = db.prepare(
          "INSERT OR IGNORE INTO publications VALUES (?)",
        );
        const migrateDeliveries = db.prepare(
          "UPDATE OR IGNORE deliveries SET publication_id = ? WHERE publication_id = ?",
        );
        const deleteLegacyDeliveries = db.prepare(
          "DELETE FROM deliveries WHERE publication_id = ?",
        );
        const deletePublication = db.prepare(
          "DELETE FROM publications WHERE id = ?",
        );
        const enqueue = db.prepare(`
          INSERT INTO deliveries (publication_id, token, title, url, due_at)
          SELECT ?, token, ?, ?, ? FROM subscriptions WHERE confirmed_at IS NOT NULL
        `);
        for (const post of posts) {
          const legacyIds = [
            ...(post.legacyIds ?? []),
            ...(unclaimedByCanonical.get(post.id) ?? []),
          ].filter(
            (legacyId, index, list) =>
              legacyId !== post.id &&
              list.indexOf(legacyId) === index &&
              existingPublications.has(legacyId),
          );
          if (legacyIds.length > 0) {
            insert.run(post.id);
            existingPublications.add(post.id);
            for (const legacyId of legacyIds) {
              migrateDeliveries.run(post.id, legacyId);
              deleteLegacyDeliveries.run(legacyId);
              deletePublication.run(legacyId);
              existingPublications.delete(legacyId);
            }
          }
          const isNew = insert.run(post.id).changes === 1;
          if (isNew) existingPublications.add(post.id);
          if (isNew && !isBaseline)
            enqueue.run(post.id, post.title, post.url, now);
        }

        db.prepare(
          `
          DELETE FROM deliveries
          WHERE publication_id NOT IN (SELECT value FROM json_each(?))
        `,
        ).run(
          JSON.stringify(
            posts.flatMap((post) => [post.id, ...(post.legacyIds ?? [])]),
          ),
        );
      });
    },
    claimDelivery(channels: Channel[], now = Date.now()) {
      return (
        claim("receipt", channels, now) ?? claim("publication", channels, now)
      );
    },
    claimReceipt(token: string, now = Date.now()) {
      return claim("receipt", ["email", "bark"], now, token);
    },
    completeDelivery,
    retryDelivery(delivery: Delivery, now = Date.now()) {
      const attempts = delivery.attempts + 1;
      if (attempts >= 5) {
        completeDelivery(delivery);
        return false;
      }
      db.prepare(
        `UPDATE ${queues[delivery.kind]} SET attempts = ?, due_at = ? WHERE id = ?`,
      ).run(attempts, now + 2 ** attempts * minute, delivery.id);
      return true;
    },
  };
}

let store: ReturnType<typeof openSubscriptionStore> | undefined;

export function getSubscriptionStore() {
  return (store ??= openSubscriptionStore(
    process.env.SUBSCRIPTIONS_DB_PATH || ".subscriptions/subscriptions.sqlite",
  ));
}

export function resetSubscriptionStore() {
  store = undefined;
}
