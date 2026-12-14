import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { SitemapItem } from "@astrojs/sitemap";
import {
  cleanupHomeShellMomentGallery,
  initHomeShellMomentGallery,
} from "../src/scripts/home-shell-moment.ts";
import { getContentDateKey } from "../src/utils/content-time-zone.ts";
import {
  inspectLocalMomentImage,
  parseExifBuffer,
  parseFrontmatterImageValue,
  parseQuickTimeCreationDate,
  parseXmpCaptureDate,
} from "../src/utils/moment-exif.ts";
import { collectMomentExifManifest } from "./generate-moment-exif.ts";
import {
  assignMomentMasonryLayout,
  buildMomentArchive,
  extractMomentCaption,
  formatMomentTimestamp,
  resolveMomentAspect,
  resolveMomentDate,
  resolveMomentDateInfo,
  resolveMomentDisplayRatio,
  type MomentItem,
} from "../src/utils/moment.ts";
import { createSitemapLastmodSerializer } from "../src/utils/sitemap-lastmod.ts";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "astro:content") {
      return nextResolve("astro/content/config", context);
    }
    return nextResolve(specifier, context);
  },
});

const { isAllowedMomentImageUrl } = await import("../src/content.config.ts");

test("resolveMomentDateInfo prefers takenAt, then EXIF DateTimeOriginal, then createdAt, then git timestamps", () => {
  const gitFallback = {
    createdAt: new Date("2025-01-01T00:00:00+08:00"),
    updatedAt: new Date("2025-02-01T00:00:00+08:00"),
  };

  const fromTakenAtWithTime = resolveMomentDateInfo(
    { takenAt: "2026-03-18 23:42", createdAt: "2026-03-20" },
    gitFallback,
  );
  assert.equal(fromTakenAtWithTime.hasTime, true);
  assert.equal(
    fromTakenAtWithTime.date
      ? formatMomentTimestamp(
          fromTakenAtWithTime.date,
          fromTakenAtWithTime.hasTime,
        )
      : null,
    "2026.03.18 23:42",
  );

  const fromExif = resolveMomentDateInfo({}, gitFallback, {
    dateTimeOriginal: "2026:05:10 18:15:30",
    offsetTimeOriginal: "+08:00",
  });
  assert.equal(fromExif.hasTime, true);
  assert.equal(
    fromExif.date ? formatMomentTimestamp(fromExif.date, true) : null,
    "2026.05.10 18:15",
  );

  const fromCreatedAt = resolveMomentDate(
    { takenAt: "not-a-date", createdAt: "2026-02-09" },
    gitFallback,
  );
  assert.equal(
    fromCreatedAt ? getContentDateKey(fromCreatedAt) : null,
    "2026-02-09",
  );

  const fromGitUpdated = resolveMomentDate(
    {},
    { createdAt: null, updatedAt: gitFallback.updatedAt },
  );
  assert.equal(
    fromGitUpdated ? getContentDateKey(fromGitUpdated) : null,
    "2025-02-01",
  );
});

test("parseExifBuffer decodes Apple iPhone IFD0, ExifSubIFD, and GPS tags and fails closed on corrupt buffers", () => {
  // Build a valid little-endian ("II") Exif\0\0 + TIFF binary payload
  const buf = Buffer.alloc(512);
  buf.write("Exif\0\0", 0, "ascii");
  const tiff = buf.subarray(6);
  tiff.write("II", 0, "ascii");
  tiff.writeUInt16LE(0x002a, 2);
  tiff.writeUInt32LE(8, 4); // IFD0 at offset 8

  let heap = 280;
  const writeAsciiData = (text: string) => {
    const bytes = Buffer.from(`${text}\0`, "utf8");
    bytes.copy(tiff, heap);
    const offset = heap;
    heap += bytes.length + (bytes.length % 2);
    return { offset, count: bytes.length };
  };
  const writeRationalData = (num: number, den: number, signed = false) => {
    const offset = heap;
    if (signed) {
      tiff.writeInt32LE(num, heap);
      tiff.writeInt32LE(den, heap + 4);
    } else {
      tiff.writeUInt32LE(num, heap);
      tiff.writeUInt32LE(den, heap + 4);
    }
    heap += 8;
    return offset;
  };
  const writeEntry = (
    base: number,
    index: number,
    tag: number,
    type: number,
    count: number,
    valueOrOffset: number,
  ) => {
    const pos = base + 2 + index * 12;
    tiff.writeUInt16LE(tag, pos);
    tiff.writeUInt16LE(type, pos + 2);
    tiff.writeUInt32LE(count, pos + 4);
    if (type === 3 && count === 1) {
      tiff.writeUInt16LE(valueOrOffset, pos + 8);
    } else if (type === 1 && count === 1) {
      tiff[pos + 8] = valueOrOffset;
    } else {
      tiff.writeUInt32LE(valueOrOffset, pos + 8);
    }
  };

  // IFD0 at 8 (4 entries -> 2 + 48 + 4 = 54 bytes, ends at 62)
  const exifIfdOffset = 64;
  const gpsIfdOffset = 200;
  tiff.writeUInt16LE(4, 8);
  const makeStr = writeAsciiData("Apple");
  const modelStr = writeAsciiData("iPhone 16 Pro");
  writeEntry(8, 0, 0x010f, 2, makeStr.count, makeStr.offset);
  writeEntry(8, 1, 0x0110, 2, modelStr.count, modelStr.offset);
  writeEntry(8, 2, 0x8769, 4, 1, exifIfdOffset);
  writeEntry(8, 3, 0x8825, 4, 1, gpsIfdOffset);

  // ExifIFD at 64 (9 entries -> 2 + 108 + 4 = 114 bytes, ends at 178)
  tiff.writeUInt16LE(9, exifIfdOffset);
  const dtStr = writeAsciiData("2026:03:18 23:42:10");
  const tzStr = writeAsciiData("+08:00");
  const lensStr = writeAsciiData("Main Camera — 24 mm f/1.78");
  writeEntry(exifIfdOffset, 0, 0x829a, 5, 1, writeRationalData(1, 125));
  writeEntry(exifIfdOffset, 1, 0x829d, 5, 1, writeRationalData(178, 100));
  writeEntry(exifIfdOffset, 2, 0x8827, 3, 1, 64);
  writeEntry(exifIfdOffset, 3, 0x9003, 2, dtStr.count, dtStr.offset);
  writeEntry(exifIfdOffset, 4, 0x9011, 2, tzStr.count, tzStr.offset);
  writeEntry(exifIfdOffset, 5, 0x9204, 10, 1, writeRationalData(-7, 10, true));
  writeEntry(exifIfdOffset, 6, 0xa001, 3, 1, 1); // sRGB
  writeEntry(exifIfdOffset, 7, 0xa405, 3, 1, 24); // 24mm equiv
  writeEntry(exifIfdOffset, 8, 0xa434, 2, lensStr.count, lensStr.offset);

  // GPSIFD at 200 (6 entries -> 2 + 72 + 4 = 78 bytes, ends at 278)
  tiff.writeUInt16LE(6, gpsIfdOffset);
  const latTriplet = heap;
  writeRationalData(35, 1);
  writeRationalData(0, 1);
  writeRationalData(4176, 100); // 35.0116 N
  const lonTriplet = heap;
  writeRationalData(135, 1);
  writeRationalData(46, 1);
  writeRationalData(516, 100); // 135.7681 E
  const altOffset = writeRationalData(420, 1);

  // Inline 2-byte ASCII ("N\0", "E\0") stored directly in value slot
  tiff.writeUInt16LE(0x0001, gpsIfdOffset + 2);
  tiff.writeUInt16LE(2, gpsIfdOffset + 4);
  tiff.writeUInt32LE(2, gpsIfdOffset + 6);
  tiff.write("N\0", gpsIfdOffset + 10, "ascii");

  writeEntry(gpsIfdOffset, 1, 0x0002, 5, 3, latTriplet);

  const lonRefPos = gpsIfdOffset + 2 + 2 * 12;
  tiff.writeUInt16LE(0x0003, lonRefPos);
  tiff.writeUInt16LE(2, lonRefPos + 2);
  tiff.writeUInt32LE(2, lonRefPos + 4);
  tiff.write("E\0", lonRefPos + 8, "ascii");

  writeEntry(gpsIfdOffset, 3, 0x0004, 5, 3, lonTriplet);
  writeEntry(gpsIfdOffset, 4, 0x0005, 1, 1, 0);
  writeEntry(gpsIfdOffset, 5, 0x0006, 5, 1, altOffset);

  const parsed = parseExifBuffer(buf);
  assert.equal(parsed.make, "Apple");
  assert.equal(parsed.model, "iPhone 16 Pro");
  assert.equal(parsed.lensModel, "Main Camera — 24 mm f/1.78");
  assert.equal(parsed.dateTimeOriginal, "2026:03:18 23:42:10");
  assert.equal(parsed.offsetTimeOriginal, "+08:00");
  assert.equal(parsed.exposureTime, 1 / 125);
  assert.equal(parsed.fNumber, 1.78);
  assert.equal(parsed.iso, 64);
  assert.equal(parsed.exposureBias, -0.7);
  assert.equal(parsed.focalLengthIn35mm, 24);
  assert.equal(parsed.colorSpace, "sRGB");
  assert.ok(
    parsed.latitude !== undefined && Math.abs(parsed.latitude - 35.0116) < 1e-4,
  );
  assert.ok(
    parsed.longitude !== undefined &&
      Math.abs(parsed.longitude - 135.7681) < 1e-4,
  );
  assert.equal(parsed.altitude, 420);

  // Truncated / malformed payloads fail closed
  assert.deepEqual(parseExifBuffer(new Uint8Array([1, 2, 3])), {});
  assert.deepEqual(parseExifBuffer(buf.subarray(0, 18)), {});
});

test("parseXmpCaptureDate and parseQuickTimeCreationDate extract fallback capture timestamps from XMP and Apple MOV boxes", () => {
  const xmpXml = new TextEncoder().encode(
    `<x:xmpmeta><rdf:RDF><rdf:Description photoshop:DateCreated="2026-09-14T20:18:45+08:00"/></rdf:RDF></x:xmpmeta>`,
  );
  assert.equal(parseXmpCaptureDate(xmpXml), "2026-09-14T20:18:45+08:00");

  // Build minimal QuickTime MOV: ftyp + moov(meta(keys + ilst))
  const makeBox = (type: string, payload: Buffer): Buffer => {
    const out = Buffer.alloc(8 + payload.byteLength);
    out.writeUInt32BE(out.byteLength, 0);
    out.write(type, 4, "latin1");
    payload.copy(out, 8);
    return out;
  };
  const keyName = Buffer.from("com.apple.quicktime.creationdate", "utf8");
  const keyEntry = Buffer.alloc(8 + keyName.byteLength);
  keyEntry.writeUInt32BE(keyEntry.byteLength, 0);
  keyEntry.write("mdta", 4, "latin1");
  keyName.copy(keyEntry, 8);
  const keysHeader = Buffer.alloc(8);
  keysHeader.writeUInt32BE(1, 4);
  const keysBox = makeBox("keys", Buffer.concat([keysHeader, keyEntry]));

  const dateText = Buffer.from("2026-11-28T19:05:33+0800", "utf8");
  const dataPayload = Buffer.concat([Buffer.alloc(8), dateText]);
  const dataBox = makeBox("data", dataPayload);
  const ilstItem = Buffer.alloc(8 + dataBox.byteLength);
  ilstItem.writeUInt32BE(ilstItem.byteLength, 0);
  ilstItem.writeUInt32BE(1, 4);
  dataBox.copy(ilstItem, 8);
  const ilstBox = makeBox("ilst", ilstItem);

  const metaBox = makeBox("meta", Buffer.concat([keysBox, ilstBox]));
  const moovBox = makeBox("moov", metaBox);
  const ftypBox = makeBox("ftyp", Buffer.from("qt  \0\0\0\0qt  ", "latin1"));
  const movBuffer = Buffer.concat([ftypBox, moovBox]);

  const qtDate = parseQuickTimeCreationDate(movBuffer);
  assert.ok(qtDate);
  assert.equal(
    qtDate.toISOString(),
    new Date("2026-11-28T19:05:33+08:00").toISOString(),
  );
  assert.equal(parseQuickTimeCreationDate(new Uint8Array([1, 2, 3, 4])), null);
});

test("inspectLocalMomentImage reads disk size, dimensions, and format from local moment assets", async () => {
  const meta = await inspectLocalMomentImage(
    "src/content/moment/template/2026-03-starlight-observatory.md",
  );
  assert.equal(meta.format, "WebP");
  assert.ok(meta.width && meta.width > 0);
  assert.ok(meta.height && meta.height > 0);
  assert.ok(meta.fileSizeBytes && meta.fileSizeBytes > 0);

  assert.equal(
    parseFrontmatterImageValue(
      "\uFEFF---\nimage: ./images/frame.jpg # local\n---\n",
    ),
    "./images/frame.jpg",
  );
  assert.equal(
    parseFrontmatterImageValue(
      "---\nimage: './images/it''s-here.jpg' # note\n---\n",
    ),
    "./images/it's-here.jpg",
  );
  assert.equal(
    parseFrontmatterImageValue(
      '---\nimage: "./images/frame#1.jpg" # note\n---\n',
    ),
    "./images/frame#1.jpg",
  );
  assert.equal(
    parseFrontmatterImageValue(
      "---\nimage: https://example.com/a.jpg#frag\n---\n",
    ),
    "https://example.com/a.jpg#frag",
  );

  const manifest = await collectMomentExifManifest();
  const manifestEntry =
    manifest["src/content/moment/template/2026-03-starlight-observatory.md"];
  assert.ok(manifestEntry);
  assert.equal(manifestEntry.format, "WebP");
  assert.equal(manifestEntry.width, meta.width);
});

test("extractMomentCaption uses frontmatter caption or strips markdown body", () => {
  assert.equal(
    extractMomentCaption("  Quiet light on stone.  ", "Ignored body"),
    "Quiet light on stone.",
  );

  assert.equal(
    extractMomentCaption(
      undefined,
      `
import Foo from "./Foo.astro";

## Morning Study

Early **sun** slicing across [the wall](https://example.com) with \`grain\`.
`,
    ),
    "Morning Study Early sun slicing across the wall with grain.",
  );
});

test("resolveMomentAspect and resolveMomentDisplayRatio preserve native ratios, honor overrides, and clamp extreme outliers", () => {
  assert.equal(resolveMomentAspect("portrait", 1600, 1000, true), "portrait");
  assert.equal(resolveMomentAspect("auto", 1600, 1000, false), "wide");
  assert.equal(resolveMomentAspect(undefined, 1440, 960, false), "landscape");
  assert.equal(resolveMomentAspect(undefined, 1440, 960, true), "wide");
  assert.equal(resolveMomentAspect(undefined, 960, 1200, false), "portrait");
  assert.equal(resolveMomentAspect(undefined, 1080, 1080, false), "square");

  // Native ratios preserved without 4-bucket cropping
  assert.deepEqual(resolveMomentDisplayRatio(undefined, 1440, 960), {
    displayRatio: 1.5,
    hasIntrinsicRatio: true,
    isTallClamped: false,
  });
  assert.deepEqual(resolveMomentDisplayRatio("auto", 1000, 1500), {
    displayRatio: 0.6667,
    hasIntrinsicRatio: true,
    isTallClamped: false,
  });
  assert.deepEqual(resolveMomentDisplayRatio(undefined, 2100, 900), {
    displayRatio: 2.3333,
    hasIntrinsicRatio: true,
    isTallClamped: false,
  });

  // Extreme long screenshot & ultra-thin banner clamped safely
  assert.deepEqual(resolveMomentDisplayRatio(undefined, 1080, 3600), {
    displayRatio: 0.6,
    hasIntrinsicRatio: true,
    isTallClamped: true,
  });
  assert.deepEqual(resolveMomentDisplayRatio(undefined, 5000, 1000), {
    displayRatio: 2.6,
    hasIntrinsicRatio: true,
    isTallClamped: false,
  });

  // Explicit preset overrides intrinsic ratio
  assert.deepEqual(resolveMomentDisplayRatio("square", 1600, 1000), {
    displayRatio: 1,
    hasIntrinsicRatio: true,
    isTallClamped: false,
  });

  // External string image without dimensions falls back to 4:3 and flags auto-hydration
  assert.deepEqual(resolveMomentDisplayRatio(undefined, undefined, undefined), {
    displayRatio: 1.3333,
    hasIntrinsicRatio: false,
    isTallClamped: false,
  });
});

test("isAllowedMomentImageUrl accepts http(s) and root-relative paths while rejecting protocol-relative and unsafe URLs", () => {
  for (const allowed of [
    "/figures/photo.webp",
    "https://cdn.example.com/moments/01.webp",
    "http://images.example.org/frame.jpg",
  ]) {
    assert.equal(isAllowedMomentImageUrl(allowed), true, allowed);
  }

  for (const rejected of [
    "",
    "   ",
    "./images/local-file.webp",
    "//evil.example.com/photo.webp",
    "/\\evil.example.com/photo.webp",
    "javascript:alert(1)",
    "data:image/svg+xml,<svg/>",
  ]) {
    assert.equal(isAllowedMomentImageUrl(rejected), false, rejected);
  }
});

test("buildMomentArchive merges EXIF + frontmatter Apple Photos metadata, protects small images, and balances Masonry columns", () => {
  const archive = buildMomentArchive([
    {
      id: "older-2025",
      title: "Older Frame",
      date: new Date("2025-06-14T21:19:00+08:00"),
      hasTime: true,
      image: "/older.webp",
      fullSrc: "/older.webp",
      width: 1280,
      height: 960,
      localMeta: {
        width: 4032,
        height: 3024,
        format: "HEIF",
        fileSizeBytes: 3_400_000,
        colorSpace: "Display P3",
        exif: {
          make: "Apple",
          model: "iPhone 15 Pro",
          lensModel: "Main Camera — 24 mm ƒ/1.78",
          iso: 400,
          focalLengthIn35mm: 24,
          exposureBias: -0.7,
          fNumber: 1.78,
          exposureTime: 1 / 40,
          latitude: 35.0056,
          longitude: -135.7712,
          altitude: 48,
        },
      },
      livePhoto: true,
      hdr: true,
      mode: "Night Mode",
      location: "Pontocho Alley · Kyoto",
    },
    {
      id: "newest-2026",
      title: "Newest Featured Frame",
      date: new Date("2026-03-18T23:42:00+08:00"),
      hasTime: true,
      featured: true,
      image: "/newest.webp",
      fullSrc: "/newest.webp",
      width: 1600,
      height: 1000,
      device: "Apple iPhone 16 Pro",
      format: "ProRAW",
      dimensions: "8064 × 6048",
    },
    {
      id: "middle-2026",
      title: "Middle Portrait Frame",
      date: new Date("2026-01-24T00:00:00+08:00"),
      hasTime: false,
      image: "/middle.webp",
      fullSrc: "/middle.webp",
      width: 960,
      height: 1200,
    },
  ]);

  assert.equal(archive.totalCount, 3);
  assert.equal(archive.columns.length, 3);
  assert.deepEqual(
    archive.groups.map((g) => [g.key, g.label, g.count]),
    [
      ["2026-03", "2026.03", 1],
      ["2026-01", "2026.01", 1],
      ["2025-06", "2025.06", 1],
    ],
  );
  assert.deepEqual(
    archive.groups.flatMap((g) => g.items.map((item) => item.orderIndex)),
    [0, 1, 2],
  );

  // Masonry 3-column shortest-column assignment:
  // #0 newest-2026 (1.6) -> col 0
  // #1 middle-2026 (0.8) -> col 1
  // #2 older-2025 (4032x3024 = 1.3333) -> col 2
  assert.deepEqual(
    archive.items.map((item) => [
      item.id,
      item.displayRatio,
      item.orderIndex,
      item.columnIndex,
    ]),
    [
      ["newest-2026", 1.6, 0, 0],
      ["middle-2026", 0.8, 1, 1],
      ["older-2025", 1.3333, 2, 2],
    ],
  );
  assert.deepEqual(
    archive.columns.map((col) => col.map((item) => item.id)),
    [["newest-2026"], ["middle-2026"], ["older-2025"]],
  );

  const featuredItem = archive.items[0];
  assert.equal(featuredItem.displayTimestamp, "2026.03.18 23:42");
  assert.equal(featuredItem.megapixels, "49 MP");
  assert.equal(featuredItem.dimensions, "8064 × 6048");
  assert.deepEqual(featuredItem.badges, ["ProRAW"]);

  const exifMerged = archive.items[2];
  assert.equal(exifMerged.displayTimestamp, "2025.06.14 21:19");
  assert.equal(exifMerged.device, "Apple iPhone 15 Pro");
  assert.equal(exifMerged.lens, "Main Camera — 24 mm ƒ/1.78");
  assert.equal(exifMerged.iso, "ISO 400");
  assert.equal(exifMerged.focalLength, "24 mm");
  assert.equal(exifMerged.ev, "-0.7 ev");
  assert.equal(exifMerged.aperture, "ƒ/1.78");
  assert.equal(exifMerged.shutter, "1/40 s");
  assert.equal(exifMerged.megapixels, "12 MP");
  assert.equal(exifMerged.dimensions, "4032 × 3024");
  assert.equal(exifMerged.format, "HEIF");
  assert.equal(exifMerged.fileSize, "3.2 MB");
  assert.equal(exifMerged.colorSpace, "Display P3");
  assert.equal(exifMerged.location, "Pontocho Alley · Kyoto");
  assert.equal(exifMerged.coordinates, "35.0056° N, 135.7712° W");
  assert.equal(exifMerged.altitude, "48 m");
  assert.deepEqual(exifMerged.badges, ["LIVE", "HDR", "Night Mode"]);
});

test("assignMomentMasonryLayout balances shortest columns across mixed aspect ratios and caps small image upscaling", () => {
  const makeItem = (
    id: string,
    displayRatio: number,
    aspect: MomentItem["aspect"] = "landscape",
  ): MomentItem => ({
    id,
    title: id,
    alt: id,
    caption: "",
    date: null,
    dateIso: "",
    displayTimestamp: "",
    location: "",
    coordinates: "",
    altitude: "",
    device: "",
    lens: "",
    iso: "",
    focalLength: "",
    ev: "",
    aperture: "",
    shutter: "",
    megapixels: "",
    dimensions: "",
    format: "",
    fileSize: "",
    colorSpace: "",
    badges: [],
    album: "",
    featured: false,
    aspect,
    displayRatio,
    hasIntrinsicRatio: true,
    isTallClamped: false,
    orderIndex: 0,
    columnIndex: 0,
    image: `/${id}.webp`,
    fullSrc: `/${id}.webp`,
  });

  // Single item stays in a single centered column
  const singleLayout = assignMomentMasonryLayout([makeItem("only", 0.75)]);
  assert.equal(singleLayout.columns.length, 1);
  assert.equal(singleLayout.items[0].columnIndex, 0);

  // Two items cap column count at 2 so no trailing empty column appears
  const pairLayout = assignMomentMasonryLayout([
    makeItem("a", 1.3333),
    makeItem("b", 0.8),
  ]);
  assert.equal(pairLayout.columns.length, 2);

  // Mixed heights across 3 Masonry columns:
  // #0 w1 (2.0, h=0.575) -> col 0
  // #1 t1 (0.6, h=1.7417) -> col 1
  // #2 l1 (1.5, h=0.7417) -> col 2
  // #3 s1 (1.0, h=1.075) -> col 0 (0.575 shortest -> 1.65)
  // #4 p1 (0.8, h=1.325) -> col 2 (0.7417 shortest -> 2.0667)
  // #5 w2 (1.6, h=0.700) -> col 0 (1.65 < 1.7417 < 2.0667)
  const laidOut = assignMomentMasonryLayout([
    makeItem("w1", 2.0, "wide"),
    makeItem("t1", 0.6, "portrait"),
    makeItem("l1", 1.5, "landscape"),
    makeItem("s1", 1.0, "square"),
    makeItem("p1", 0.8, "portrait"),
    makeItem("w2", 1.6, "wide"),
  ]);

  assert.equal(laidOut.columns.length, 3);
  assert.deepEqual(
    laidOut.items.map((item) => [item.id, item.orderIndex, item.columnIndex]),
    [
      ["w1", 0, 0],
      ["t1", 1, 1],
      ["l1", 2, 2],
      ["s1", 3, 0],
      ["p1", 4, 2],
      ["w2", 5, 0],
    ],
  );

  // Small low-res image receives maxRenderWidth cap (1.25x) while hi-res image has none
  const smallAndLarge = buildMomentArchive([
    {
      id: "tiny",
      title: "Tiny Sticker",
      date: new Date("2026-04-01T10:00:00+08:00"),
      image: "/tiny.webp",
      fullSrc: "/tiny.webp",
      width: 320,
      height: 240,
    },
    {
      id: "hires",
      title: "HiRes Frame",
      date: new Date("2026-03-01T10:00:00+08:00"),
      image: "/hires.webp",
      fullSrc: "/hires.webp",
      width: 1440,
      height: 960,
    },
  ]);
  assert.equal(smallAndLarge.items[0].maxRenderWidth, 400);
  assert.equal(smallAndLarge.items[1].maxRenderWidth, undefined);
});

test("sitemap lastmod rolls moment takenAt dates into /moment/ and / while ignoring drafts", (t) => {
  const tempRoot = mkdtempSync(join(tmpdir(), "astro-star-moment-sitemap-"));
  t.after(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  const momentDir = join(tempRoot, "moment");
  mkdirSync(momentDir, { recursive: true });
  writeFileSync(
    join(momentDir, "published.md"),
    `---\ntitle: Published Frame\nimage: ./images/01.webp\ntakenAt: 2026-08-15\n---\n`,
    "utf8",
  );
  writeFileSync(
    join(momentDir, "draft.md"),
    `---\ntitle: Hidden Draft\nimage: ./images/02.webp\ntakenAt: 2026-12-01\npublished: false # draft\n---\n`,
    "utf8",
  );

  const serialize = createSitemapLastmodSerializer("https://example.com", {
    contentRoot: tempRoot,
    gitTimestamps: {},
  });

  const momentRoute = serialize({
    url: "https://example.com/moment/",
  } as SitemapItem);
  const homeRoute = serialize({
    url: "https://example.com/",
  } as SitemapItem);
  const childRoute = serialize({
    url: "https://example.com/moment/published/",
  } as SitemapItem);

  const expectedIso = new Date("2026-08-15T00:00:00+08:00").toISOString();
  assert.equal(momentRoute.lastmod, expectedIso);
  assert.equal(homeRoute.lastmod, expectedIso);
  assert.equal(childRoute.lastmod, undefined);
});

test("moment lightbox renders Apple Photos inspector, toggles info with key I, clears stale src, guards close races, and cleans up", (t) => {
  class FakeElement extends EventTarget {
    attrs = new Map<string, string>();
    children: FakeElement[] = [];
    className = "";
    dataset: Record<string, string | undefined> = {};
    decoding = "";
    disabled = false;
    hidden = false;
    id = "";
    parentElement: FakeElement | null = null;
    styleProps = new Map<string, string>();
    style = {
      setProperty: (key: string, value: string) =>
        this.styleProps.set(key, value),
      getPropertyValue: (key: string) => this.styleProps.get(key) ?? "",
    };
    tagName: string;
    textContent = "";
    type = "";

    constructor(tagName: string) {
      super();
      this.tagName = tagName.toUpperCase();
    }

    setAttribute(name: string, value: string) {
      this.attrs.set(name, String(value));
    }

    getAttribute(name: string) {
      return this.attrs.get(name) ?? null;
    }

    removeAttribute(name: string) {
      this.attrs.delete(name);
    }

    append(...nodes: FakeElement[]) {
      for (const node of nodes) {
        node.parentElement = this;
        this.children.push(node);
      }
    }

    remove() {
      if (!this.parentElement) return;
      this.parentElement.children = this.parentElement.children.filter(
        (child) => child !== this,
      );
      this.parentElement = null;
    }

    focus() {
      doc.activeElement = this;
    }

    private matchesSimple(selector: string): boolean {
      if (selector.startsWith("#")) {
        return this.id === selector.slice(1);
      }
      if (selector.startsWith(".")) {
        return this.className.split(/\s+/).includes(selector.slice(1));
      }
      if (selector === "img") {
        return this.tagName === "IMG";
      }
      if (selector === "button:not(.moment-lightbox-backdrop):not(:disabled)") {
        return (
          this.tagName === "BUTTON" &&
          !this.className.split(/\s+/).includes("moment-lightbox-backdrop") &&
          !this.disabled
        );
      }
      const attrMatch = selector.match(/^\[([a-z0-9-]+)(?:='([^']*)')?\]$/i);
      if (attrMatch) {
        const [, attrName, expected] = attrMatch;
        const camelKey = attrName
          .replace(/^data-/, "")
          .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
        const actual =
          attrName.startsWith("data-") && camelKey in this.dataset
            ? this.dataset[camelKey]
            : (this.attrs.get(attrName) ?? undefined);
        return expected === undefined
          ? actual !== undefined
          : actual === expected;
      }
      return false;
    }

    closest(selector: string): FakeElement | null {
      let current: FakeElement | null = this;
      while (current) {
        if (current.matchesSimple(selector)) return current;
        current = current.parentElement;
      }
      return null;
    }

    querySelector(selector: string): FakeElement | null {
      return this.querySelectorAll(selector)[0] ?? null;
    }

    querySelectorAll(selector: string): FakeElement[] {
      const results: FakeElement[] = [];
      for (const child of this.children) {
        if (child.matchesSimple(selector)) results.push(child);
        results.push(...child.querySelectorAll(selector));
      }
      return results;
    }
  }

  class FakeImageElement extends FakeElement {
    alt = "";
    complete = false;
    naturalWidth = 0;
    naturalHeight = 0;
    clientWidth = 0;
    clientHeight = 0;
    currentSrc = "";
    removedSrcLog: string[] = [];

    constructor() {
      super("img");
    }

    get src() {
      return this.attrs.get("src") ?? "";
    }

    set src(value: string) {
      this.attrs.set("src", value);
    }

    override removeAttribute(name: string) {
      if (name === "src") {
        this.removedSrcLog.push(this.src);
      }
      super.removeAttribute(name);
    }
  }

  class FakeButtonElement extends FakeElement {
    constructor() {
      super("button");
    }
  }

  const gallery = new FakeElement("div");
  gallery.dataset.momentGallery = "";

  const makeTrigger = (
    title: string,
    fullSrc: string,
    featured: boolean,
  ): FakeButtonElement => {
    const btn = new FakeButtonElement();
    btn.dataset.momentOpen = "";
    btn.dataset.momentFullSrc = fullSrc;
    btn.dataset.momentTitle = title;
    btn.dataset.momentMeta = JSON.stringify({
      title,
      caption: `${title} caption`,
      timestamp: "2026.03.18 23:42",
      location: "Observatory Hill · Nagano",
      coordinates: "35.9432° N, 138.4718° E",
      altitude: "1920 m",
      device: "Apple iPhone 16 Pro",
      lens: "Main Camera — 24 mm ƒ/1.78",
      iso: "ISO 640",
      focalLength: "24 mm",
      ev: "-0.3 ev",
      aperture: "ƒ/1.78",
      shutter: "3 s",
      megapixels: "48 MP",
      dimensions: "8064 × 6048",
      format: "ProRAW",
      fileSize: "54.6 MB",
      colorSpace: "Display P3",
      badges: ["HDR", "ProRAW", "Night Mode"],
      featured,
    });
    const img = new FakeImageElement();
    img.src = `${fullSrc}?thumb=1`;
    img.setAttribute("alt", `${title} alt`);
    btn.append(img);
    return btn;
  };

  // Simulate Masonry column DOM order where col 0 holds #0 and #2 while col 1 holds #1,
  // plus an external auto-ratio card without SSR dimensions.
  const firstTrigger = makeTrigger(
    "First Frame",
    "https://cdn.example.com/01.webp",
    true,
  );
  firstTrigger.dataset.momentOrder = "0";

  const secondTrigger = makeTrigger(
    "Second Frame",
    "https://cdn.example.com/02.webp",
    false,
  );
  secondTrigger.dataset.momentOrder = "1";

  const thirdCard = new FakeElement("figure");
  thirdCard.className = "moment-card";
  thirdCard.dataset.momentAutoRatio = "true";
  const thirdTrigger = makeTrigger(
    "Third Tiny Tall Frame",
    "https://cdn.example.com/03.webp",
    false,
  );
  thirdTrigger.dataset.momentOrder = "2";
  const thirdThumb = thirdTrigger.querySelector("img") as FakeImageElement;
  thirdThumb.complete = true;
  thirdThumb.naturalWidth = 300;
  thirdThumb.naturalHeight = 900; // ratio 0.3333 -> clamps to 0.6 & small matte 375px
  thirdCard.append(thirdTrigger);

  const col0 = new FakeElement("div");
  col0.append(firstTrigger, thirdCard);
  const col1 = new FakeElement("div");
  col1.append(secondTrigger);
  gallery.append(col0, col1);

  const body = new FakeElement("body");
  body.append(gallery);

  const htmlClasses = new Set<string>();
  const timers = new Map<number, () => void>();
  let nextTimerId = 1;

  const doc = Object.assign(new EventTarget(), {
    activeElement: firstTrigger as FakeElement | null,
    body,
    documentElement: {
      classList: {
        add: (cls: string) => htmlClasses.add(cls),
        remove: (cls: string) => htmlClasses.delete(cls),
      },
    },
    createElement(tag: string) {
      if (tag === "img") return new FakeImageElement();
      if (tag === "button") return new FakeButtonElement();
      return new FakeElement(tag);
    },
    getElementById(id: string) {
      return body.children.find((child) => child.id === id) ?? null;
    },
    querySelector(selector: string) {
      return body.querySelector(selector);
    },
  });

  const win = Object.assign(new EventTarget(), {
    setTimeout(callback: () => void) {
      const id = nextTimerId++;
      timers.set(id, callback);
      return id;
    },
    clearTimeout(id: number) {
      timers.delete(id);
    },
    matchMedia() {
      return { matches: false };
    },
  });

  const replacements = {
    Element: FakeElement,
    HTMLElement: FakeElement,
    HTMLButtonElement: FakeButtonElement,
    HTMLImageElement: FakeImageElement,
    document: doc,
    window: win,
  };
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries(replacements)) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  t.after(() => {
    cleanupHomeShellMomentGallery();
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });

  initHomeShellMomentGallery();

  // Auto-ratio external image hydrated its clamped aspect ratio and small-image matte width
  assert.equal(thirdCard.style.getPropertyValue("--moment-aspect"), "0.6");
  assert.equal(thirdCard.style.getPropertyValue("--moment-max-img-w"), "375px");
  assert.match(thirdCard.className, /moment-card--tall-clamped/);
  assert.match(thirdCard.className, /moment-card--matte/);
  assert.equal(thirdCard.dataset.momentAutoRatio, undefined);

  // 1. Open first frame and verify Apple Photos Inspector fields
  const openClick = new Event("click", { bubbles: true });
  Object.defineProperty(openClick, "target", { value: firstTrigger });
  gallery.dispatchEvent(openClick);

  const lightbox = doc.getElementById("moment-lightbox");
  assert.ok(lightbox);
  assert.equal(lightbox.hidden, false);
  assert.equal(
    lightbox.querySelector("[data-moment-exif-device]")?.textContent,
    "Apple iPhone 16 Pro",
  );
  assert.equal(
    lightbox.querySelector("[data-moment-exif-lens]")?.textContent,
    "Main Camera — 24 mm ƒ/1.78",
  );
  assert.equal(
    lightbox.querySelector("[data-moment-exif-format]")?.textContent,
    "ProRAW",
  );
  assert.equal(
    lightbox.querySelectorAll(".moment-exif-exposure-cell").length,
    5,
  );
  assert.equal(
    lightbox.querySelector("[data-moment-exif-location]")?.textContent,
    "Observatory Hill · Nagano",
  );
  assert.equal(
    lightbox.querySelector("[data-moment-exif-coords]")?.textContent,
    "35.9432° N, 138.4718° E · 1920 m",
  );

  // 2. Pressing "i" toggles inspector visibility and updates data-inspector-open for expanded stage height
  const inspector = lightbox.querySelector("[data-moment-lightbox-inspector]");
  assert.equal(inspector?.hidden, false);
  assert.equal(lightbox.dataset.inspectorOpen, "true");
  doc.dispatchEvent(
    Object.assign(new Event("keydown", { bubbles: true, cancelable: true }), {
      key: "i",
    }),
  );
  assert.equal(inspector?.hidden, true);
  assert.equal(lightbox.dataset.inspectorOpen, "false");
  doc.dispatchEvent(
    Object.assign(new Event("keydown", { bubbles: true, cancelable: true }), {
      key: "i",
    }),
  );
  assert.equal(inspector?.hidden, false);
  assert.equal(lightbox.dataset.inspectorOpen, "true");

  // 3. ArrowRight steps chronologically (#0 -> #1 in col1, NOT #2 in col0) and clears stale src
  const lbImage = lightbox.querySelector(
    ".moment-lightbox-image",
  ) as FakeImageElement;
  lbImage.complete = true;
  lbImage.naturalWidth = 1080;
  lbImage.naturalHeight = 3600; // long screenshot -> zoomable
  lbImage.clientWidth = 240;
  lbImage.clientHeight = 800;

  doc.dispatchEvent(
    Object.assign(new Event("keydown", { bubbles: true, cancelable: true }), {
      key: "ArrowRight",
    }),
  );
  assert.deepEqual(lbImage.removedSrcLog, ["https://cdn.example.com/01.webp"]);
  assert.equal(lbImage.src, "https://cdn.example.com/02.webp");
  assert.equal(lbImage.dataset.zoomable, "true");

  // Clicking zoomable image toggles actual-size scrollable mode, and stepping resets zoom
  const zoomClick = new Event("click", { bubbles: true });
  Object.defineProperty(zoomClick, "target", { value: lbImage });
  doc.dispatchEvent(zoomClick);
  assert.equal(lightbox.dataset.lightboxZoom, "actual");
  assert.equal(lightbox.dataset.lightboxZoomAxis, "tall");

  doc.dispatchEvent(
    Object.assign(new Event("keydown", { bubbles: true, cancelable: true }), {
      key: "ArrowRight",
    }),
  );
  assert.equal(lbImage.src, "https://cdn.example.com/03.webp");
  assert.equal(lightbox.dataset.lightboxZoom, undefined);

  // 4. Escape starts closing transition; ArrowLeft during closing is ignored
  const escKey = Object.assign(
    new Event("keydown", { bubbles: true, cancelable: true }),
    { key: "Escape" },
  );
  doc.dispatchEvent(escKey);
  assert.equal(lightbox.dataset.lightboxState, "closing");
  doc.dispatchEvent(
    Object.assign(new Event("keydown", { bubbles: true, cancelable: true }), {
      key: "ArrowLeft",
    }),
  );
  assert.equal(lbImage.src, "https://cdn.example.com/03.webp");

  for (const callback of timers.values()) callback();
  timers.clear();
  assert.equal(lightbox.hidden, true);
  assert.equal(doc.activeElement, firstTrigger);

  // 5. SPA cleanup removes DOM lightbox
  gallery.dispatchEvent(openClick);
  cleanupHomeShellMomentGallery();
  assert.equal(doc.getElementById("moment-lightbox"), null);
});
