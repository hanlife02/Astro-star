import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import nodemailer from "nodemailer";
import type Mail from "nodemailer/lib/mailer";
import { site } from "../src/config/site";
import { POST } from "../src/pages/api/subscriptions/preferences";
import { POST as telegramWebhook } from "../src/pages/api/subscriptions/telegram";
import { sendSubscriptionMessage } from "../src/server/subscriptions/notifications";
import { getSubscriptionSettings } from "../src/server/subscriptions/settings";
import {
  getSubscriptionStore,
  openSubscriptionStore,
  resetSubscriptionStore,
} from "../src/server/subscriptions/store";

interface MockContentEntry {
  id: string;
  data: {
    routeSlug?: string;
    title?: string;
    published?: boolean;
  };
}

let mockCollections: Record<"blog" | "note" | "project", MockContentEntry[]> = {
  blog: [],
  note: [],
  project: [],
};

(
  globalThis as typeof globalThis & {
    __mockGetCollection?: (
      section: "blog" | "note" | "project",
      filter?: (entry: MockContentEntry) => boolean,
    ) => Promise<MockContentEntry[]>;
  }
).__mockGetCollection = async (section, filter) => {
  const entries = mockCollections[section] ?? [];
  return filter ? entries.filter(filter) : entries;
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "astro:content") {
      return {
        shortCircuit: true,
        url: "data:text/javascript,export const getCollection = (...args) => globalThis.__mockGetCollection(...args);",
      };
    }
    return nextResolve(specifier, context);
  },
});

const minute = 60_000;
const oldPost = {
  id: "blog/old",
  title: "Old post",
  url: "https://example.com/blog/old/",
};
const newPost = {
  id: "note/new",
  title: "New post",
  url: "https://example.com/note/new/",
};

function configure(t: TestContext, env: Record<string, string>) {
  resetSubscriptionStore();
  for (const [key, value] of Object.entries(env)) {
    const before = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (before === undefined) delete process.env[key];
      else process.env[key] = before;
    });
  }
}

async function post(
  action: string,
  fields: Record<string, string>,
  options: { ip?: string; clientAddress?: string } = {},
) {
  const headers = new Headers();
  if (options.ip) headers.set("x-forwarded-for", options.ip);
  const request = new Request(
    "https://example.com/api/subscriptions/preferences",
    {
      method: "POST",
      headers,
      body: new URLSearchParams({ action, ...fields }),
    },
  );
  return POST({
    request,
    clientAddress: options.clientAddress,
  } as Parameters<typeof POST>[0]);
}

test("only confirmed subscribers receive new publications after the baseline", (t) => {
  const store = openSubscriptionStore(":memory:");
  t.after(() => store.close());
  const email = store.requestConfirmation("email", "reader@example.com", 0)!;
  const bark = store.requestConfirmation("bark", "bark-device-key", 0)!;
  assert.equal(store.confirmSubscription(email.token, 1), true);
  store.updateTelegramSubscription("123", true, 1);

  store.recordPublications([oldPost], 2);
  const receipt = store.claimDelivery(["email", "bark", "telegram"], 2)!;
  assert.equal(receipt.kind, "receipt");
  assert.equal(receipt.token, email.token);
  store.completeDelivery(receipt);
  assert.equal(
    store.claimDelivery(["email", "bark", "telegram"], 2),
    undefined,
  );
  store.recordPublications([{ ...oldPost, title: "Edited title" }, newPost], 3);
  const emailJob = store.claimDelivery(["email"], 3)!;
  assert.equal(emailJob.kind, "publication");
  assert.equal(emailJob.token, email.token);
  assert.equal(emailJob.url, newPost.url);
  store.completeDelivery(emailJob);
  assert.equal(store.claimDelivery(["bark"], 3), undefined);

  assert.equal(store.confirmSubscription(bark.token, 4), true);
  store.completeDelivery(store.claimReceipt(bark.token, 4)!);
  store.updateTelegramSubscription("123", false, 4);
  store.recordPublications([oldPost, newPost], 5);
  assert.equal(
    store.claimDelivery(["email", "bark", "telegram"], 5),
    undefined,
  );
});

test("Bark and Email each get one success notice with a working unsubscribe link", async (t) => {
  configure(t, {
    SUBSCRIPTIONS_DB_PATH: ":memory:",
    SUBSCRIPTIONS_SMTP_HOST: "smtp.example.com",
    SUBSCRIPTIONS_SMTP_FROM: "test@example.com",
    SUBSCRIPTIONS_BARK: "true",
  });
  const emails: Mail.Options[] = [];
  // Keep the providers busy until both subscriptions have been confirmed in the UI.
  const providerReply = Promise.withResolvers<void>();
  t.after(() => providerReply.resolve());
  const pushes: {
    device_key: string;
    icon: string;
    title: string;
    body: string;
    url: string;
  }[] = [];
  t.mock.method(nodemailer, "createTransport", () => ({
    sendMail(message: Mail.Options) {
      emails.push(message);
      if (emails.length === 2) return providerReply.promise;
    },
  }));
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "https://api.day.app/push");
    pushes.push(JSON.parse(String(init.body)));
    if (pushes.length === 2) await providerReply.promise;
    return Response.json({ code: 200 });
  });
  for (const channel of ["email", "bark"] as const) {
    const destination =
      channel === "email" ? "reader@example.com" : "bark-device-key";
    assert.equal((await post(channel, { destination })).status, 200);
    const link =
      channel === "email"
        ? String(emails[0].text).split("\n\n").at(-1)!
        : pushes[0].url;
    const confirmation = `Open the link below within 24 hours to confirm your subscription to ${site.site.name} and receive notifications when new articles are published.`;
    const token = new URLSearchParams(new URL(link).hash.slice(1)).get(
      "subscribe",
    )!;
    const repeat = {
      destination:
        channel === "email" ? " reader@EXAMPLE.COM " : ` ${destination} `,
    };
    const pending = await (await post(channel, repeat)).json();
    assert.match(pending.message, /Check/);
    assert.equal(pending.next, undefined);
    assert.equal(
      (await (await post("manage", { token })).json()).next,
      "confirm",
    );
    const confirmations = await Promise.all([
      post("confirm", { token }),
      post("confirm", { token }),
    ]);
    for (const response of confirmations)
      assert.equal((await response.json()).next, "unsubscribe");
    const duplicate = await (await post(channel, repeat)).json();
    assert.deepEqual(duplicate, {
      message:
        channel === "email"
          ? "This email address is already subscribed."
          : "This Bark device key is already subscribed.",
      next: "request-unsubscribe",
    });
    if (channel === "email") {
      assert.equal(emails.length, 2);
      assert.equal(emails[0].subject, "Confirm Subscription");
      assert.equal(emails[0].text, `${confirmation}\n\n${link}`);
      assert.deepEqual(emails[1].to, { name: "", address: destination });
      assert.equal(emails[1].subject, "Successfully Subscribed");
      assert.equal(
        emails[1].text,
        `Thank you for subscribing to ${site.site.name}. We’ll email you as soon as new articles are published. If you no longer wish to receive new notifications, you can unsubscribe by clicking on the link below.\n\nUnsubscribe: ${link}`,
      );
      assert.deepEqual(emails[1].headers, { "List-Unsubscribe": `<${link}>` });
    } else {
      assert.equal(pushes.length, 2);
      assert.equal(pushes[0].title, "Confirm Subscription");
      assert.equal(pushes[0].body, confirmation);
      const icon = new URL(
        site.site.iconSrc.trim() || "/site-icon.svg",
        site.site.url,
      ).href;
      for (const push of pushes) assert.equal(push.icon, icon);
      assert.equal(pushes[1].device_key, destination);
      assert.equal(pushes[1].title, "Successfully Subscribed");
      assert.equal(
        pushes[1].body,
        `Thank you for subscribing to ${site.site.name}. Bark will notify you immediately when new articles are published. If you no longer wish to receive new notifications, you can unsubscribe by clicking on the link below.`,
      );
      assert.equal(pushes[1].url, link);
      assert.equal(JSON.stringify(pushes[1]).split(link).length - 1, 1);
    }
    const recovery = { ...repeat, intent: "unsubscribe" };
    const replies = await Promise.all([
      post(channel, recovery),
      post(channel, recovery),
    ]);
    const messages = await Promise.all(
      replies.map((response) => response.text()),
    );
    assert.ok(
      messages.some((message) => message.includes("for your unsubscribe link")),
    );
    assert.ok(
      messages.some((message) => message.includes("request another later")),
    );
    assert.ok(messages.every((message) => !message.includes(token)));
    if (channel === "email") {
      assert.equal(emails.length, 3);
      assert.deepEqual(emails[2].to, { name: "", address: destination });
      assert.equal(emails[2].subject, "Unsubscribe");
      assert.ok(String(emails[2].text).endsWith(link));
    } else {
      assert.equal(pushes.length, 3);
      assert.equal(pushes[2].device_key, destination);
      assert.equal(pushes[2].url, link);
      assert.equal(pushes[2].title, "Unsubscribe");
    }
    assert.equal(
      (await (await post("manage", { token })).json()).next,
      "unsubscribe",
    );
    assert.equal((await post("unsubscribe", { token })).status, 200);
    assert.equal((await post("confirm", { token })).status, 410);
    assert.match(
      (await (await post(channel, recovery)).json()).message,
      /no active subscription/,
    );
  }
});

test("repeated Telegram starts share a private unsubscribe link and allow a fresh subscription after opting out", async (t) => {
  configure(t, {
    SUBSCRIPTIONS_DB_PATH: ":memory:",
    SUBSCRIPTIONS_TELEGRAM_BOT_USERNAME: "example_bot",
    SUBSCRIPTIONS_TELEGRAM_BOT_TOKEN: "test-token",
    SUBSCRIPTIONS_TELEGRAM_WEBHOOK_SECRET: "test-secret",
  });
  async function command(text: string) {
    const request = new Request(
      "https://example.com/api/subscriptions/telegram",
      {
        method: "POST",
        headers: { "x-telegram-bot-api-secret-token": "test-secret" },
        body: JSON.stringify({
          message: { text, chat: { type: "private", id: 4242 } },
        }),
      },
    );
    return (
      await telegramWebhook({ request } as Parameters<
        typeof telegramWebhook
      >[0])
    ).json();
  }
  const first = await command("/start subscribe");
  assert.equal(
    first.text,
    `You’re subscribed to ${site.site.name}. Send /stop to unsubscribe.`,
  );
  const duplicate = await command("/start");
  assert.deepEqual(await command("/start subscribe"), duplicate);
  assert.equal(
    duplicate.text,
    `This Telegram account is already subscribed to ${site.site.name}.`,
  );
  assert.equal(duplicate.chat_id, 4242);
  const button = duplicate.reply_markup.inline_keyboard[0][0];
  assert.equal(button.text, "Unsubscribe");
  const url = new URL(button.url);
  assert.equal(url.origin, new URL(site.site.url).origin);
  const token = new URLSearchParams(url.hash.slice(1)).get("subscribe")!;
  assert.equal(
    (await (await post("manage", { token })).json()).next,
    "unsubscribe",
  );
  assert.equal((await post("unsubscribe", { token })).status, 200);
  assert.deepEqual(await command("/start"), first);
  assert.equal((await post("manage", { token })).status, 410);
  assert.match((await command("/stop")).text, /unsubscribed/);
  assert.deepEqual(await command("/start"), first);
});

test("a failed receipt survives restart and is dropped if the reader unsubscribes", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "astro-star-receipts-"));
  const filename = join(directory, "subscriptions.sqlite");
  const first = openSubscriptionStore(filename);
  const { token } = first.requestConfirmation("bark", "bark-device-key", 0)!;
  assert.ok(first.confirmSubscription(token, 1));
  const receipt = first.claimReceipt(token, 1)!;
  assert.equal(first.claimDelivery(["bark"], 1), undefined);
  assert.ok(first.retryDelivery(receipt, 1));
  first.close();
  const reopened = openSubscriptionStore(filename);
  t.after(() => {
    reopened.close();
    rmSync(directory, { recursive: true, force: true });
  });
  assert.equal(reopened.claimDelivery(["bark"], 2 * minute), undefined);
  const retry = reopened.claimDelivery(["bark"], 2 * minute + 1)!;
  assert.equal(retry.kind, "receipt");
  assert.equal(retry.attempts, 1);
  assert.ok(reopened.unsubscribe(token));
  assert.equal(reopened.claimDelivery(["bark"], 8 * minute), undefined);
});

test("confirmation links expire and reissuing a link replaces the pending token", (t) => {
  const store = openSubscriptionStore(":memory:");
  t.after(() => store.close());
  const initial = store.requestConfirmation("email", "reader@example.com", 0)!;
  assert.equal(
    store.requestConfirmation("email", "reader@example.com", minute),
    undefined,
  );
  const replacement = store.requestConfirmation(
    "email",
    "reader@example.com",
    15 * minute,
  )!;
  assert.notEqual(replacement.token, initial.token);
  assert.equal(store.getSubscription(initial.token, 15 * minute), undefined);
  assert.equal(
    store.getSubscription(replacement.token, 15 * minute)?.confirmed_at,
    null,
  );
  assert.equal(
    store.getSubscription(replacement.token, (24 * 60 + 15) * minute),
    undefined,
  );
  assert.equal(
    store.confirmSubscription(initial.token, 15 * minute + 1),
    false,
  );
  assert.equal(
    store.confirmSubscription(replacement.token, (24 * 60 + 15) * minute),
    false,
  );
});

test("delivery leases and retries survive restarts and unpublished entries drop from the queue", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "astro-star-subscriptions-"));
  const filename = join(directory, "subscriptions.sqlite");
  const first = openSubscriptionStore(filename);
  const second = openSubscriptionStore(filename);
  t.after(() => {
    second.close();
    rmSync(directory, { recursive: true, force: true });
  });

  first.updateTelegramSubscription("123", true, 0);
  first.recordPublications([oldPost], 0);
  first.recordPublications([oldPost, newPost], 1);
  const job = first.claimDelivery(["telegram"], 1)!;
  assert.equal(second.claimDelivery(["telegram"], 1), undefined);
  first.close();

  const retry = second.claimDelivery(["telegram"], 5 * minute + 1)!;
  assert.equal(retry.id, job.id);
  assert.equal(second.retryDelivery(retry, 6 * minute), true);
  assert.equal(second.claimDelivery(["telegram"], 8 * minute - 1), undefined);
  const next = second.claimDelivery(["telegram"], 8 * minute)!;
  assert.equal(next.attempts, 1);
  second.recordPublications([oldPost], 9 * minute);
  assert.equal(second.claimDelivery(["telegram"], 20 * minute), undefined);
});

test("email local-part casing is normalized and matched case-insensitively across fresh and legacy stores", async (t) => {
  configure(t, {
    SUBSCRIPTIONS_DB_PATH: ":memory:",
    SUBSCRIPTIONS_SMTP_HOST: "smtp.example.com",
    SUBSCRIPTIONS_SMTP_FROM: "test@example.com",
  });
  const emails: Mail.Options[] = [];
  t.mock.method(nodemailer, "createTransport", () => ({
    sendMail(message: Mail.Options) {
      emails.push(message);
    },
  }));

  const client = { ip: "198.51.100.10" };
  const subscribeRes = await post(
    "email",
    { destination: "Alice@Example.com" },
    client,
  );
  assert.equal(subscribeRes.status, 200);
  assert.equal(emails.length, 1);
  assert.deepEqual(emails[0].to, { name: "", address: "alice@example.com" });

  const link = String(emails[0].text).split("\n\n").at(-1)!;
  const token = new URLSearchParams(new URL(link).hash.slice(1)).get(
    "subscribe",
  )!;
  assert.equal((await post("confirm", { token }, client)).status, 200);
  assert.equal(emails.length, 2);

  for (const variant of ["alice@example.com", "ALICE@EXAMPLE.COM"]) {
    const duplicate = await post("email", { destination: variant }, client);
    assert.equal(duplicate.status, 200);
    assert.deepEqual(await duplicate.json(), {
      message: "This email address is already subscribed.",
      next: "request-unsubscribe",
    });
  }
  assert.equal(emails.length, 2);

  const recovery = await post(
    "email",
    { destination: "ALICE@example.com", intent: "unsubscribe" },
    client,
  );
  assert.equal(recovery.status, 200);
  assert.match((await recovery.json()).message, /for your unsubscribe link/);
  assert.equal(emails.length, 3);
  assert.ok(String(emails[2].text).endsWith(link));

  assert.equal((await post("unsubscribe", { token }, client)).status, 200);
  const inactive = await post(
    "email",
    { destination: "Alice@Example.com", intent: "unsubscribe" },
    client,
  );
  assert.equal(inactive.status, 200);
  assert.equal(
    (await inactive.json()).message,
    "This email address has no active subscription.",
  );

  // Verify existing SQLite DB migration (missing client_key + mixed-case legacy row).
  const directory = mkdtempSync(join(tmpdir(), "astro-star-legacy-db-"));
  const filename = join(directory, "subscriptions.sqlite");
  const legacyToken = "a".repeat(43);
  const rawDb = new DatabaseSync(filename);
  rawDb.exec(`
    CREATE TABLE subscriptions (
      token TEXT PRIMARY KEY,
      channel TEXT NOT NULL,
      destination TEXT NOT NULL,
      confirmed_at INTEGER,
      requested_at INTEGER NOT NULL,
      UNIQUE (channel, destination)
    );
    CREATE TABLE opt_in_requests (requested_at INTEGER NOT NULL);
  `);
  rawDb
    .prepare(
      "INSERT INTO subscriptions (token, channel, destination, confirmed_at, requested_at) VALUES (?, 'email', 'Legacy.Alice@Example.com', 10, 5)",
    )
    .run(legacyToken);
  rawDb.prepare("INSERT INTO opt_in_requests VALUES (5)").run();
  rawDb.close();

  const migrated = openSubscriptionStore(filename);
  t.after(() => {
    migrated.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const legacyLookup = migrated.requestConfirmation(
    "email",
    "legacy.alice@example.com",
    20,
    "legacy-client",
  );
  assert.deepEqual(legacyLookup, {
    status: "confirmed",
    token: legacyToken,
    confirmed: true,
  });
});

test("per-client rate limiting isolates abusive IPs and limits status probes without blocking other clients", async (t) => {
  configure(t, {
    SUBSCRIPTIONS_DB_PATH: ":memory:",
    SUBSCRIPTIONS_SMTP_HOST: "smtp.example.com",
    SUBSCRIPTIONS_SMTP_FROM: "test@example.com",
  });
  const emails: Mail.Options[] = [];
  t.mock.method(nodemailer, "createTransport", () => ({
    sendMail(message: Mail.Options) {
      emails.push(message);
    },
  }));

  const clientA = { ip: "198.51.100.20, 10.0.0.1" };
  const clientB = { clientAddress: "198.51.100.21" };

  // Client B subscribes and confirms an address first.
  const bInitial = await post(
    "email",
    { destination: "member-b@example.com" },
    clientB,
  );
  assert.equal(bInitial.status, 200);
  const bLink = String(emails.at(-1)!.text).split("\n\n").at(-1)!;
  const bToken = new URLSearchParams(new URL(bLink).hash.slice(1)).get(
    "subscribe",
  )!;
  assert.equal((await post("confirm", { token: bToken }, clientB)).status, 200);

  // Client A exhausts its 15 requests/hour allowance with a mix of opt-ins and status probes.
  for (let i = 0; i < 15; i += 1) {
    const fields: Record<string, string> =
      i % 2 === 0
        ? { destination: `probe-${i}@example.com`, intent: "unsubscribe" }
        : { destination: `burst-${i}@example.com` };
    const response = await post("email", fields, clientA);
    assert.equal(response.status, 200);
  }

  // Subsequent subscribe attempts and status enumeration probes from Client A return 429.
  for (const blockedFields of [
    { destination: "overflow@example.com" },
    { destination: "member-b@example.com" },
    { destination: "member-b@example.com", intent: "unsubscribe" },
    { destination: "unsubscribed@example.com", intent: "unsubscribe" },
  ] as Record<string, string>[]) {
    const blocked = await post("email", blockedFields, clientA);
    assert.equal(blocked.status, 429);
    assert.deepEqual(await blocked.json(), {
      message: "Too many subscription requests. Please try again later.",
    });
  }

  // Client B remains unaffected and can still subscribe normally.
  const bSecond = await post(
    "email",
    { destination: "second-b@example.com" },
    clientB,
  );
  assert.equal(bSecond.status, 200);
  assert.deepEqual(await bSecond.json(), {
    message: "Check your email for a subscription link.",
  });
});

test("transient confirmation send failures return 503 and roll back the cooldown so immediate retries succeed", async (t) => {
  configure(t, {
    SUBSCRIPTIONS_DB_PATH: ":memory:",
    SUBSCRIPTIONS_SMTP_HOST: "smtp.example.com",
    SUBSCRIPTIONS_SMTP_FROM: "test@example.com",
  });
  let shouldFail = true;
  const emails: Mail.Options[] = [];
  t.mock.method(nodemailer, "createTransport", () => ({
    sendMail(message: Mail.Options) {
      if (shouldFail) throw new Error("Temporary SMTP connection failure");
      emails.push(message);
    },
  }));
  t.mock.method(console, "warn", () => {});

  const client = { ip: "198.51.100.30" };
  const failed = await post(
    "email",
    { destination: "transient@example.com" },
    client,
  );
  assert.equal(failed.status, 503);
  assert.deepEqual(await failed.json(), {
    message: "We couldn’t send the confirmation link. Please try again later.",
  });
  assert.equal(emails.length, 0);

  // Provider recovers immediately (within the 15-minute cooldown window).
  shouldFail = false;
  const retried = await post(
    "email",
    { destination: "transient@example.com" },
    client,
  );
  assert.equal(retried.status, 200);
  assert.deepEqual(await retried.json(), {
    message: "Check your email for a subscription link.",
  });
  assert.equal(emails.length, 1);

  const link = String(emails[0].text).split("\n\n").at(-1)!;
  const token = new URLSearchParams(new URL(link).hash.slice(1)).get(
    "subscribe",
  )!;
  const confirmed = await post("confirm", { token }, client);
  assert.equal(confirmed.status, 200);
  assert.equal((await confirmed.json()).next, "unsubscribe");

  // Releasing a failed replacement request restores the prior unexpired confirmation token.
  const store = openSubscriptionStore(":memory:");
  t.after(() => store.close());
  const first = store.requestConfirmation("email", "restore@example.com", 0)!;
  const second = store.requestConfirmation(
    "email",
    "restore@example.com",
    20 * minute,
  )!;
  assert.equal(
    store.releaseConfirmationRequest(
      "email",
      "restore@example.com",
      second.token,
    ),
    true,
  );
  assert.equal(
    store.getSubscription(first.token, 20 * minute)?.token,
    first.token,
  );
  const third = store.requestConfirmation(
    "email",
    "restore@example.com",
    20 * minute + 1,
  )!;
  assert.notEqual(third.token, first.token);
});

test("legacy path-based publication IDs migrate to canonical route IDs without duplicate deliveries", (t) => {
  const store = openSubscriptionStore(":memory:");
  t.after(() => store.close());

  const firstReader = store.requestConfirmation(
    "email",
    "reader1@example.com",
    0,
  )!;
  const secondReader = store.requestConfirmation(
    "email",
    "reader2@example.com",
    0,
  )!;
  assert.equal(store.confirmSubscription(firstReader.token, 1), true);
  assert.equal(store.confirmSubscription(secondReader.token, 1), true);
  store.completeDelivery(store.claimReceipt(firstReader.token, 1)!);
  store.completeDelivery(store.claimReceipt(secondReader.token, 1)!);

  // Baseline recorded with legacy v1.1.2 `${section}/${entry.id}` identifiers.
  store.recordPublications(
    [
      {
        id: "blog/2025/hello",
        title: "Hello",
        url: "https://example.com/blog/hello/",
      },
      {
        id: "blog/2025/simultaneous-move",
        title: "Simultaneous Move",
        url: "https://example.com/blog/simultaneous-move/",
      },
    ],
    2,
  );

  // One post published under legacy IDs with one completed delivery and one retry in flight.
  store.recordPublications(
    [
      {
        id: "blog/2025/hello",
        title: "Hello",
        url: "https://example.com/blog/hello/",
      },
      {
        id: "blog/2025/simultaneous-move",
        title: "Simultaneous Move",
        url: "https://example.com/blog/simultaneous-move/",
      },
      {
        id: "blog/2025/in-flight",
        title: "In Flight",
        url: "https://example.com/blog/in-flight/",
      },
    ],
    3,
  );
  const completedJob = store.claimDelivery(["email"], 3)!;
  store.completeDelivery(completedJob);
  const retryingJob = store.claimDelivery(["email"], 3)!;
  assert.equal(store.retryDelivery(retryingJob, 3), true);
  assert.equal(store.claimDelivery(["email"], 3), undefined);

  // Upgrade to canonical `${section}/${slug}` IDs (including moving directories).
  store.recordPublications(
    [
      {
        id: "blog/hello",
        legacyIds: ["blog/2025/hello"],
        title: "Hello",
        url: "https://example.com/blog/hello/",
      },
      {
        id: "blog/simultaneous-move",
        legacyIds: ["blog/archive/simultaneous-move"],
        title: "Simultaneous Move",
        url: "https://example.com/blog/simultaneous-move/",
      },
      {
        id: "blog/in-flight",
        legacyIds: ["blog/archive/in-flight"],
        title: "In Flight",
        url: "https://example.com/blog/in-flight/",
      },
    ],
    4,
  );

  // No duplicate deliveries are enqueued for any already-published post.
  assert.equal(store.claimDelivery(["email"], 4), undefined);

  // The in-flight retry delivery survived foreign-key migration and remains claimable when due.
  const migratedRetry = store.claimDelivery(["email"], 3 + 2 * minute)!;
  assert.equal(migratedRetry.kind, "publication");
  assert.equal(migratedRetry.url, "https://example.com/blog/in-flight/");
  assert.equal(migratedRetry.attempts, 1);
  store.completeDelivery(migratedRetry);

  // Subsequent directory reorganizations keeping the same canonical ID also stay silent.
  store.recordPublications(
    [
      {
        id: "blog/hello",
        legacyIds: ["blog/notes/2026/hello"],
        title: "Hello",
        url: "https://example.com/blog/hello/",
      },
      {
        id: "blog/simultaneous-move",
        legacyIds: ["blog/2026/simultaneous-move"],
        title: "Simultaneous Move",
        url: "https://example.com/blog/simultaneous-move/",
      },
      {
        id: "blog/in-flight",
        legacyIds: ["blog/2026/in-flight"],
        title: "In Flight",
        url: "https://example.com/blog/in-flight/",
      },
    ],
    10 * minute,
  );
  assert.equal(store.claimDelivery(["email"], 10 * minute), undefined);
});

test("worker batch delivery reuses one pooled SMTP transport, closes it after the batch, and ignores moved folders", async (t) => {
  configure(t, {
    SUBSCRIPTIONS_DB_PATH: ":memory:",
    SUBSCRIPTIONS_SMTP_HOST: "smtp.example.com",
    SUBSCRIPTIONS_SMTP_FROM: "test@example.com",
  });
  const { deliverPublications } =
    await import("../src/server/subscriptions/worker");
  const store = getSubscriptionStore();

  const firstReader = store.requestConfirmation("email", "batch1@example.com")!;
  const secondReader = store.requestConfirmation(
    "email",
    "batch2@example.com",
  )!;
  assert.equal(store.confirmSubscription(firstReader.token), true);
  assert.equal(store.confirmSubscription(secondReader.token), true);
  // Drain one receipt and leave one receipt queued so the batch delivers both receipt + publications.
  store.completeDelivery(store.claimReceipt(firstReader.token)!);
  t.after(() => {
    mockCollections = { blog: [], note: [], project: [] };
    store.unsubscribe(firstReader.token);
    store.unsubscribe(secondReader.token);
  });

  let createTransportCalls = 0;
  let closeCalls = 0;
  const transportOptions: unknown[] = [];
  const sentEmails: Mail.Options[] = [];
  t.mock.method(nodemailer, "createTransport", (options: unknown) => {
    createTransportCalls++;
    transportOptions.push(options);
    return {
      async sendMail(message: Mail.Options) {
        sentEmails.push(message);
      },
      close() {
        closeCalls++;
      },
    };
  });

  // Baseline tick: delivers only the 1 remaining queued receipt using 1 transport + 1 close.
  mockCollections = {
    blog: [{ id: "2025/hello", data: { title: "Hello", published: true } }],
    note: [],
    project: [],
  };
  await deliverPublications();
  assert.equal(createTransportCalls, 1);
  assert.equal(closeCalls, 1);
  assert.equal(sentEmails.length, 1);
  assert.equal(sentEmails[0].subject, "Successfully Subscribed");

  // Moving `2025/hello` to `archive/hello` without new posts triggers zero emails and zero transports.
  mockCollections = {
    blog: [{ id: "archive/hello", data: { title: "Hello", published: true } }],
    note: [],
    project: [],
  };
  await deliverPublications();
  assert.equal(createTransportCalls, 1);
  assert.equal(closeCalls, 1);
  assert.equal(sentEmails.length, 1);

  // Publishing a new post alongside the moved post sends 2 emails over 1 shared transport and closes it once.
  mockCollections = {
    blog: [
      { id: "2026/archive/hello", data: { title: "Hello", published: true } },
      { id: "2026/fresh-post", data: { title: "Fresh Post", published: true } },
    ],
    note: [],
    project: [],
  };
  await deliverPublications();
  assert.equal(createTransportCalls, 2);
  assert.equal(closeCalls, 2);
  assert.equal(sentEmails.length, 3);
  assert.deepEqual(
    sentEmails.slice(1).map((mail) => mail.subject),
    ["Fresh Post", "Fresh Post"],
  );
  assert.match(String(sentEmails[1].text), /\/blog\/fresh-post\//);
  assert.equal(
    (transportOptions[1] as { pool?: boolean; maxConnections?: number }).pool,
    true,
  );
  assert.equal(
    (transportOptions[1] as { pool?: boolean; maxConnections?: number })
      .maxConnections,
    1,
  );

  // One-off messages without a pre-created batch transport create and close their own transport.
  await sendSubscriptionMessage(
    getSubscriptionSettings(),
    "email",
    "single@example.com",
    {
      title: "One-off",
      body: "Direct email",
      url: "https://example.com/",
    },
  );
  assert.equal(createTransportCalls, 3);
  assert.equal(closeCalls, 3);
});
