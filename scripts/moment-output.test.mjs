import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { parse } from "parse5";
import sharp from "sharp";
import {
  processAndSaveMomentPhoto,
  saveMomentLiveVideo,
} from "../src/server/moment/media.ts";
import {
  openMomentStore,
  resetMomentStoreCache,
} from "../src/server/moment/store.ts";

const BUILD_SERVER_ENTRY = join(process.cwd(), "dist", "server", "entry.mjs");

function getAttribute(node, name) {
  return node.attrs?.find((attribute) => attribute.name === name)?.value;
}

function hasClass(node, className) {
  return getAttribute(node, "class")?.split(/\s+/).includes(className) ?? false;
}

function findAll(node, predicate, matches = []) {
  if (predicate(node)) matches.push(node);
  for (const child of node.childNodes ?? []) findAll(child, predicate, matches);
  return matches;
}

function findOne(node, predicate) {
  return findAll(node, predicate)[0];
}

function getText(node) {
  if (node.nodeName === "#text") return node.value ?? "";
  return (node.childNodes ?? []).map(getText).join("");
}

async function startBuiltServer(t) {
  assert.equal(
    existsSync(BUILD_SERVER_ENTRY),
    true,
    "missing dist/server/entry.mjs (run pnpm build first)",
  );
  process.env.ASTRO_NODE_AUTOSTART = "disabled";
  const { handler } = await import(pathToFileURL(BUILD_SERVER_ENTRY).href);
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.close();
  });
  const address = server.address();
  return `http://127.0.0.1:${address.port}`;
}

test("built SSR /moment/ page renders pure-photo stream, embeds Apple Photos hover metadata, and merges SQLite mobile uploads", async (t) => {
  const tempDataDir = mkdtempSync(join(tmpdir(), "astro-star-moment-ssr-"));
  const prevDataDir = process.env.MOMENT_DATA_DIR;
  const prevAdminSecret = process.env.MOMENT_ADMIN_SECRET;
  process.env.MOMENT_DATA_DIR = tempDataDir;
  process.env.MOMENT_ADMIN_SECRET = "";
  resetMomentStoreCache();

  t.after(() => {
    resetMomentStoreCache();
    if (prevDataDir === undefined) delete process.env.MOMENT_DATA_DIR;
    else process.env.MOMENT_DATA_DIR = prevDataDir;
    if (prevAdminSecret === undefined) delete process.env.MOMENT_ADMIN_SECRET;
    else process.env.MOMENT_ADMIN_SECRET = prevAdminSecret;
    rmSync(tempDataDir, { recursive: true, force: true });
  });

  const baseUrl = await startBuiltServer(t);

  // 1. Fresh SSR /moment/ with only Git template entries (no SQLite DB file created on disk)
  const initialRes = await fetch(`${baseUrl}/moment/`);
  assert.equal(initialRes.status, 200);
  assert.equal(existsSync(join(tempDataDir, "moments.sqlite")), false);

  const document = parse(await initialRes.text());

  const background = findOne(document, (node) => hasClass(node, "moment-bg"));
  assert.ok(background, "expected .moment-bg backdrop");
  const backgroundCanvas = findOne(
    background,
    (node) => node.tagName === "canvas" && hasClass(node, "moment-bg__canvas"),
  );
  assert.ok(backgroundCanvas, "expected .moment-bg__canvas inside .moment-bg");

  const srHeading = findOne(
    document,
    (node) => node.tagName === "h1" && hasClass(node, "moment-sr-only"),
  );
  assert.ok(srHeading, "expected screen-reader h1 heading");
  assert.equal(getText(srHeading).trim(), "Moment");

  for (const forbiddenClass of [
    "moment-header",
    "moment-year-section",
    "moment-year-header",
    "moment-year-title",
    "moment-timeline",
    "moment-month-group",
    "moment-month-header",
    "moment-month-label",
    "content-toc",
    "moment-filters",
    "moment-card-bar",
    "moment-card-body",
    "article-comments",
    "moment-studio-fab",
  ]) {
    assert.equal(
      findAll(document, (node) => hasClass(node, forbiddenClass)).length,
      0,
      `did not expect element .${forbiddenClass} on unauthenticated pure-photo moment page`,
    );
  }

  const masonryCols = findAll(document, (node) =>
    hasClass(node, "moment-masonry-col"),
  );
  assert.equal(masonryCols.length, 3, "expected 3 balanced Masonry columns");

  const cards = findAll(document, (node) => hasClass(node, "moment-card"));
  assert.equal(cards.length, 6);

  const seenAspectVars = new Set();
  for (const card of cards) {
    const styleAttr = getAttribute(card, "style") ?? "";
    const aspectMatch = styleAttr.match(/--moment-aspect:\s*([0-9.]+)/);
    assert.ok(aspectMatch, "card should inline exact --moment-aspect ratio");
    seenAspectVars.add(aspectMatch[1]);
    assert.match(styleAttr, /--moment-order:\s*\d+/);
    assert.ok(getAttribute(card, "data-moment-order") !== undefined);

    const trigger = findOne(
      card,
      (node) => getAttribute(node, "data-moment-open") !== undefined,
    );
    assert.ok(trigger, "card should expose [data-moment-open] trigger");
    assert.equal(
      getAttribute(trigger, "data-moment-order"),
      getAttribute(card, "data-moment-order"),
    );
    const rawMeta = getAttribute(trigger, "data-moment-meta");
    assert.ok(rawMeta, "trigger should carry Apple Photos JSON metadata");
    const parsedMeta = JSON.parse(rawMeta);
    assert.ok(parsedMeta.title);
    assert.ok(parsedMeta.timestamp);
    assert.ok(parsedMeta.device);
    assert.ok(parsedMeta.iso);
    assert.ok(parsedMeta.focalLength);
    assert.ok(parsedMeta.aperture);
    assert.ok(parsedMeta.shutter);
    assert.ok(parsedMeta.dimensions);
    assert.ok(parsedMeta.location);

    const overlay = findOne(card, (node) =>
      hasClass(node, "moment-card-overlay"),
    );
    assert.ok(overlay, "card should include hover metadata overlay");
  }
  assert.equal(
    seenAspectVars.size,
    5,
    "expected all 5 distinct native aspect ratios (1.6, 0.8, 1.5, 1, 1.3333) preserved without 4-bucket cropping",
  );

  // 2. Seed a mobile-uploaded photo into SQLite + mediaDir and verify live SSR merge + /api/moment/media/[file]
  const sampleImage = await sharp({
    create: {
      width: 1400,
      height: 1000,
      channels: 3,
      background: { r: 24, g: 32, b: 48 },
    },
  })
    .jpeg()
    .toBuffer();

  const mediaDir = join(tempDataDir, "media");
  const processed = await processAndSaveMomentPhoto(
    sampleImage,
    mediaDir,
    "IMG_9001.JPG",
  );
  const sampleMov = Buffer.concat([
    Buffer.from([0, 0, 0, 20]),
    Buffer.from("ftypqt  \0\0\0\0qt  ", "latin1"),
    Buffer.from([0, 0, 0, 24]),
    Buffer.from("mdat", "latin1"),
    Buffer.alloc(16, 0x33),
  ]);
  const savedLive = saveMomentLiveVideo(
    sampleMov,
    mediaDir,
    processed.entryId,
    "IMG_9001.MOV",
    "video/quicktime",
  );
  const store = openMomentStore(join(tempDataDir, "moments.sqlite"));
  store.insertEntry({
    id: processed.entryId,
    title: "Mobile Instant Upload",
    alt: "Mobile Instant Upload",
    caption: "Published from iPhone",
    takenAtMs: new Date("2026-12-01T19:30:00+08:00").getTime(),
    hasTime: true,
    location: "Tokyo Tower",
    coordinates: "",
    latitude: null,
    longitude: null,
    altitude: "",
    device: "Apple iPhone 16 Pro",
    lens: "Main Camera — 24 mm ƒ/1.78",
    iso: "ISO 80",
    focalLength: "24 mm",
    ev: "0 ev",
    aperture: "ƒ/1.78",
    shutter: "1/120 s",
    dimensions: "1400 × 1000",
    megapixels: "1.4 MP",
    format: "JPEG",
    fileSize: "18 KB",
    colorSpace: "Display P3",
    hdr: true,
    livePhoto: true,
    liveVideoFilename: savedLive.filename,
    raw: false,
    mode: "",
    album: "Mobile",
    featured: true,
    aspect: "auto",
    displayWidth: processed.inspected.displayWidth,
    displayHeight: processed.inspected.displayHeight,
    variants: processed.variants,
  });
  store.savePasskey({
    credentialId: "passkey-touch-id-demo",
    publicKeyPem: "-----BEGIN PUBLIC KEY-----\ndemo\n-----END PUBLIC KEY-----",
    algorithm: -7,
    signCount: 0,
    label: "MacBook Touch ID",
  });
  store.close();

  const mergedRes = await fetch(`${baseUrl}/moment/`);
  assert.equal(mergedRes.status, 200);
  const mergedDoc = parse(await mergedRes.text());
  const lockedFab = findOne(
    mergedDoc,
    (node) =>
      hasClass(node, "moment-studio-fab") &&
      getAttribute(node, "data-moment-studio-open") !== undefined,
  );
  assert.ok(
    lockedFab,
    "expected visible .moment-studio-fab upload trigger once a Passkey is bound",
  );
  assert.equal(getAttribute(lockedFab, "data-moment-studio-state"), "locked");

  const mergedCards = findAll(mergedDoc, (node) =>
    hasClass(node, "moment-card"),
  );
  assert.equal(mergedCards.length, 7);

  const newestTrigger = findOne(
    mergedCards[0],
    (node) => getAttribute(node, "data-moment-open") !== undefined,
  );
  assert.equal(
    getAttribute(newestTrigger, "data-moment-title"),
    "Mobile Instant Upload",
  );
  assert.equal(
    getAttribute(newestTrigger, "data-moment-live-src"),
    `/api/moment/media/${savedLive.filename}`,
  );
  const livePill = findOne(mergedCards[0], (node) =>
    hasClass(node, "moment-live-pill"),
  );
  assert.ok(
    livePill,
    "expected visible .moment-live-pill badge on Live Photo card",
  );

  const cardEditBtn = findOne(mergedCards[0], (node) =>
    hasClass(node, "moment-card-edit-btn"),
  );
  assert.ok(
    cardEditBtn,
    "expected owner .moment-card-edit-btn on uploaded SQLite photo card",
  );
  assert.equal(
    getAttribute(cardEditBtn, "data-moment-card-edit"),
    processed.entryId,
  );
  assert.equal(
    findAll(mergedDoc, (node) => hasClass(node, "moment-card-edit-btn")).length,
    1,
    "static git template cards must not render uploaded-entry edit buttons",
  );

  const mediaRes = await fetch(
    `${baseUrl}/api/moment/media/${processed.variants[0].filename}`,
  );
  assert.equal(mediaRes.status, 200);
  assert.equal(mediaRes.headers.get("content-type"), "image/webp");
  assert.match(mediaRes.headers.get("cache-control") ?? "", /immutable/);

  const liveRangeRes = await fetch(
    `${baseUrl}/api/moment/media/${savedLive.filename}`,
    { headers: { Range: "bytes=0-7" } },
  );
  assert.equal(liveRangeRes.status, 206);
  assert.equal(liveRangeRes.headers.get("content-type"), "video/quicktime");
  assert.equal(
    liveRangeRes.headers.get("content-range"),
    `bytes 0-7/${sampleMov.byteLength}`,
  );
  assert.equal((await liveRangeRes.arrayBuffer()).byteLength, 8);

  const traversalRes = await fetch(
    `${baseUrl}/api/moment/media/..%2Fmoments.sqlite`,
  );
  assert.equal(traversalRes.status, 404);

  const shortcutRes = await fetch(
    `${baseUrl}/api/moment/moment-upload.shortcut`,
  );
  assert.equal(shortcutRes.status, 200);
  assert.equal(
    shortcutRes.headers.get("content-type"),
    "application/x-shortcuts",
  );
  assert.match(
    shortcutRes.headers.get("content-disposition") ?? "",
    /Moment Upload\.shortcut/,
  );
  const shortcutBytes = Buffer.from(await shortcutRes.arrayBuffer());
  assert.ok(
    shortcutBytes.byteLength > 10_000,
    "expected Apple-signed .shortcut archive payload",
  );
  assert.equal(
    shortcutBytes.subarray(0, 4).toString("ascii"),
    "AEA1",
    "expected Apple Encrypted Archive (AEA1) signed shortcut header",
  );
});

test("moment page integration preserves lazy module loading, sitemap registration, and branch-sync guards", () => {
  const pageModulesSource = readFileSync(
    join(process.cwd(), "src", "scripts", "home-shell-page-modules.ts"),
    "utf8",
  );
  assert.match(pageModulesSource, /name:\s*"moment-gallery"/);
  assert.match(pageModulesSource, /selector:\s*"\[data-moment-gallery\]"/);
  assert.match(pageModulesSource, /name:\s*"moment-background"/);
  assert.match(pageModulesSource, /selector:\s*"\.moment-bg__canvas"/);

  const astroConfigSource = readFileSync(
    join(process.cwd(), "astro.config.mjs"),
    "utf8",
  );
  assert.match(astroConfigSource, /customPages:\s*\[new URL\("\/moment\/"/);

  const syncWorkflowSource = readFileSync(
    join(process.cwd(), ".github", "workflows", "sync-main-to-ethan.yml"),
    "utf8",
  );
  assert.match(syncWorkflowSource, /^\s+src\/content\/moment\/template$/m);

  const configExtractSource = readFileSync(
    join(process.cwd(), "scripts", "config-extract.mjs"),
    "utf8",
  );
  assert.match(configExtractSource, /"src\/content\/moment"/);

  const configApplySource = readFileSync(
    join(process.cwd(), "scripts", "config-apply.mjs"),
    "utf8",
  );
  assert.match(configApplySource, /"src\/content\/moment\/template"/);

  const momentStudioSource = readFileSync(
    join(process.cwd(), "src", "scripts", "home-shell-moment-studio.ts"),
    "utf8",
  );
  assert.match(
    momentStudioSource,
    /MOMENT_SHORTCUT_ICLOUD_URL\s*=\s*"https:\/\/www\.icloud\.com\/shortcuts\/[0-9a-f]{32}"/,
    "one-click shortcut install must use an official iCloud share link",
  );
  assert.doesNotMatch(
    momentStudioSource,
    /shortcuts:\/\/import-shortcut\?url=\$\{encodeURIComponent\(shortcutFileUrl\)\}/,
    "must not pass non-iCloud self-hosted URL to shortcuts://import-shortcut",
  );
  assert.match(
    momentStudioSource,
    /\/api\/moment\/moment-upload\.shortcut/,
    "must keep self-hosted .shortcut direct download fallback",
  );
});
