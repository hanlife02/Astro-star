import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, relative, resolve } from "node:path";
import sharp from "sharp";

export interface ParsedExifData {
  make?: string;
  model?: string;
  lensMake?: string;
  lensModel?: string;
  dateTimeOriginal?: string;
  offsetTimeOriginal?: string;
  exposureTime?: number;
  fNumber?: number;
  iso?: number;
  exposureBias?: number;
  focalLength?: number;
  focalLengthIn35mm?: number;
  colorSpace?: string;
  pixelWidth?: number;
  pixelHeight?: number;
  latitude?: number;
  longitude?: number;
  altitude?: number;
}

export interface LocalMomentImageMetadata {
  width?: number;
  height?: number;
  format?: string;
  fileSizeBytes?: number;
  colorSpace?: string;
  exif: ParsedExifData;
}

const TIFF_TYPE_SIZES: Record<number, number> = {
  1: 1, // BYTE
  2: 1, // ASCII
  3: 2, // SHORT
  4: 4, // LONG
  5: 8, // RATIONAL
  7: 1, // UNDEFINED
  9: 4, // SLONG
  10: 8, // SRATIONAL
  129: 1, // UTF-8 (Exif 3.0)
};

const FORMAT_LABELS: Record<string, string> = {
  avif: "AVIF",
  dng: "RAW",
  gif: "GIF",
  heic: "HEIF",
  heif: "HEIF",
  jpeg: "JPEG",
  jpg: "JPEG",
  png: "PNG",
  raw: "RAW",
  tif: "TIFF",
  tiff: "TIFF",
  webp: "WebP",
};

function findTiffStart(bytes: Uint8Array): number {
  if (
    bytes.length >= 14 &&
    bytes[0] === 0x45 && // E
    bytes[1] === 0x78 && // x
    bytes[2] === 0x69 && // i
    bytes[3] === 0x66 && // f
    bytes[4] === 0x00 &&
    bytes[5] === 0x00
  ) {
    return 6;
  }

  if (
    bytes.length >= 8 &&
    ((bytes[0] === 0x49 && bytes[1] === 0x49) ||
      (bytes[0] === 0x4d && bytes[1] === 0x4d))
  ) {
    return 0;
  }

  return -1;
}

/**
 * Parse standard TIFF / Exif SubIFD / GPS SubIFD metadata from a raw EXIF buffer
 * without external binary dependencies. Malformed or truncated entries fail closed.
 */
export function parseExifBuffer(input: Uint8Array): ParsedExifData {
  const tiffStart = findTiffStart(input);
  if (tiffStart < 0) return {};

  const view = new DataView(
    input.buffer,
    input.byteOffset + tiffStart,
    input.byteLength - tiffStart,
  );
  if (view.byteLength < 8) return {};

  const byteOrder = view.getUint16(0, false);
  const littleEndian =
    byteOrder === 0x4949 ? true : byteOrder === 0x4d4d ? false : null;
  if (littleEndian === null) return {};

  if (view.getUint16(2, littleEndian) !== 0x002a) return {};

  const inBounds = (offset: number, length: number) =>
    offset >= 0 && length >= 0 && offset + length <= view.byteLength;

  const readU16 = (offset: number) =>
    inBounds(offset, 2) ? view.getUint16(offset, littleEndian) : undefined;
  const readU32 = (offset: number) =>
    inBounds(offset, 4) ? view.getUint32(offset, littleEndian) : undefined;
  const readI32 = (offset: number) =>
    inBounds(offset, 4) ? view.getInt32(offset, littleEndian) : undefined;

  const resolveValueOffset = (
    entryOffset: number,
    type: number,
    count: number,
  ): { offset: number; byteLength: number } | null => {
    const unitSize = TIFF_TYPE_SIZES[type];
    if (!unitSize || count <= 0 || count > 65536) return null;
    const byteLength = unitSize * count;
    if (byteLength <= 4) {
      return inBounds(entryOffset + 8, byteLength)
        ? { offset: entryOffset + 8, byteLength }
        : null;
    }
    const pointer = readU32(entryOffset + 8);
    if (pointer === undefined || !inBounds(pointer, byteLength)) return null;
    return { offset: pointer, byteLength };
  };

  const readAscii = (
    entryOffset: number,
    type: number,
    count: number,
  ): string | undefined => {
    if (type !== 2 && type !== 129) return undefined;
    const loc = resolveValueOffset(entryOffset, type, count);
    if (!loc) return undefined;
    const slice = new Uint8Array(
      view.buffer,
      view.byteOffset + loc.offset,
      loc.byteLength,
    );
    const nullIndex = slice.indexOf(0);
    const clean = nullIndex >= 0 ? slice.subarray(0, nullIndex) : slice;
    const decoded = new TextDecoder("utf-8", { fatal: false })
      .decode(clean)
      .trim();
    return decoded || undefined;
  };

  const readUnsignedInt = (
    entryOffset: number,
    type: number,
    count: number,
  ): number | undefined => {
    const loc = resolveValueOffset(entryOffset, type, count);
    if (!loc) return undefined;
    if (type === 1) return view.getUint8(loc.offset);
    if (type === 3) return readU16(loc.offset);
    if (type === 4) return readU32(loc.offset);
    return undefined;
  };

  const readRational = (
    entryOffset: number,
    type: number,
    count: number,
    index = 0,
  ): number | undefined => {
    if ((type !== 5 && type !== 10) || index >= count) return undefined;
    const loc = resolveValueOffset(entryOffset, type, count);
    if (!loc) return undefined;
    const itemOffset = loc.offset + index * 8;
    if (type === 5) {
      const num = readU32(itemOffset);
      const den = readU32(itemOffset + 4);
      if (num === undefined || !den) return undefined;
      return num / den;
    }
    const num = readI32(itemOffset);
    const den = readI32(itemOffset + 4);
    if (num === undefined || !den) return undefined;
    return num / den;
  };

  const readRationalTriplet = (
    entryOffset: number,
    type: number,
    count: number,
  ): [number, number, number] | undefined => {
    if (type !== 5 || count < 3) return undefined;
    const d = readRational(entryOffset, type, count, 0);
    const m = readRational(entryOffset, type, count, 1);
    const s = readRational(entryOffset, type, count, 2);
    if (d === undefined || m === undefined || s === undefined) return undefined;
    return [d, m, s];
  };

  const walkIfd = (
    ifdOffset: number,
    onTag: (
      tag: number,
      type: number,
      count: number,
      entryOffset: number,
    ) => void,
  ) => {
    const entryCount = readU16(ifdOffset);
    if (entryCount === undefined || entryCount > 512) return;
    for (let i = 0; i < entryCount; i += 1) {
      const entryOffset = ifdOffset + 2 + i * 12;
      if (!inBounds(entryOffset, 12)) break;
      const tag = readU16(entryOffset);
      const type = readU16(entryOffset + 2);
      const count = readU32(entryOffset + 4);
      if (tag === undefined || type === undefined || count === undefined) break;
      onTag(tag, type, count, entryOffset);
    }
  };

  const ifd0Offset = readU32(4);
  if (ifd0Offset === undefined || !inBounds(ifd0Offset, 2)) return {};

  const result: ParsedExifData = {};
  let fallbackDateTime: string | undefined;
  let exifIfdOffset: number | undefined;
  let gpsIfdOffset: number | undefined;

  walkIfd(ifd0Offset, (tag, type, count, entryOffset) => {
    switch (tag) {
      case 0x010f: {
        const value = readAscii(entryOffset, type, count);
        if (value !== undefined) result.make = value;
        break;
      }
      case 0x0110: {
        const value = readAscii(entryOffset, type, count);
        if (value !== undefined) result.model = value;
        break;
      }
      case 0x0132:
        fallbackDateTime = readAscii(entryOffset, type, count);
        break;
      case 0x8769:
        exifIfdOffset = readUnsignedInt(entryOffset, type, count);
        break;
      case 0x8825:
        gpsIfdOffset = readUnsignedInt(entryOffset, type, count);
        break;
    }
  });

  if (exifIfdOffset !== undefined && inBounds(exifIfdOffset, 2)) {
    let digitizedDateTime: string | undefined;
    let fallbackOffsetTime: string | undefined;
    let digitizedOffsetTime: string | undefined;
    walkIfd(exifIfdOffset, (tag, type, count, entryOffset) => {
      switch (tag) {
        case 0x829a: {
          const value = readRational(entryOffset, type, count);
          if (value !== undefined) result.exposureTime = value;
          break;
        }
        case 0x829d: {
          const value = readRational(entryOffset, type, count);
          if (value !== undefined) result.fNumber = value;
          break;
        }
        case 0x8827:
        case 0x8833: {
          const value = readUnsignedInt(entryOffset, type, count);
          if (value !== undefined) result.iso ??= value;
          break;
        }
        case 0x9003: {
          const value = readAscii(entryOffset, type, count);
          if (value !== undefined) result.dateTimeOriginal = value;
          break;
        }
        case 0x9004: {
          const value = readAscii(entryOffset, type, count);
          if (value !== undefined) digitizedDateTime = value;
          break;
        }
        case 0x9010:
          fallbackOffsetTime = readAscii(entryOffset, type, count);
          break;
        case 0x9011: {
          const value = readAscii(entryOffset, type, count);
          if (value !== undefined) result.offsetTimeOriginal = value;
          break;
        }
        case 0x9012:
          digitizedOffsetTime = readAscii(entryOffset, type, count);
          break;
        case 0x9204: {
          const value = readRational(entryOffset, type, count);
          if (value !== undefined) result.exposureBias = value;
          break;
        }
        case 0x920a: {
          const value = readRational(entryOffset, type, count);
          if (value !== undefined) result.focalLength = value;
          break;
        }
        case 0xa001: {
          const cs = readUnsignedInt(entryOffset, type, count);
          if (cs === 1) result.colorSpace = "sRGB";
          break;
        }
        case 0xa002: {
          const value = readUnsignedInt(entryOffset, type, count);
          if (value !== undefined) result.pixelWidth = value;
          break;
        }
        case 0xa003: {
          const value = readUnsignedInt(entryOffset, type, count);
          if (value !== undefined) result.pixelHeight = value;
          break;
        }
        case 0xa405: {
          const value = readUnsignedInt(entryOffset, type, count);
          if (value !== undefined) result.focalLengthIn35mm = value;
          break;
        }
        case 0xa433: {
          const value = readAscii(entryOffset, type, count);
          if (value !== undefined) result.lensMake = value;
          break;
        }
        case 0xa434: {
          const value = readAscii(entryOffset, type, count);
          if (value !== undefined) result.lensModel = value;
          break;
        }
      }
    });
    if (digitizedDateTime !== undefined) {
      result.dateTimeOriginal ??= digitizedDateTime;
    }
    if (digitizedOffsetTime !== undefined) {
      result.offsetTimeOriginal ??= digitizedOffsetTime;
    }
    if (fallbackOffsetTime !== undefined) {
      result.offsetTimeOriginal ??= fallbackOffsetTime;
    }
  }

  if (fallbackDateTime !== undefined) {
    result.dateTimeOriginal ??= fallbackDateTime;
  }

  if (gpsIfdOffset !== undefined && inBounds(gpsIfdOffset, 2)) {
    let latRef: string | undefined;
    let lonRef: string | undefined;
    let latDms: [number, number, number] | undefined;
    let lonDms: [number, number, number] | undefined;
    let altRef = 0;
    let altMeters: number | undefined;

    walkIfd(gpsIfdOffset, (tag, type, count, entryOffset) => {
      switch (tag) {
        case 0x0001:
          latRef = readAscii(entryOffset, type, count)?.toUpperCase();
          break;
        case 0x0002:
          latDms = readRationalTriplet(entryOffset, type, count);
          break;
        case 0x0003:
          lonRef = readAscii(entryOffset, type, count)?.toUpperCase();
          break;
        case 0x0004:
          lonDms = readRationalTriplet(entryOffset, type, count);
          break;
        case 0x0005:
          altRef = readUnsignedInt(entryOffset, type, count) ?? 0;
          break;
        case 0x0006:
          altMeters = readRational(entryOffset, type, count);
          break;
      }
    });

    if (latDms && lonDms) {
      const lat = latDms[0] + latDms[1] / 60 + latDms[2] / 3600;
      const lon = lonDms[0] + lonDms[1] / 60 + lonDms[2] / 3600;
      if (
        Number.isFinite(lat) &&
        Number.isFinite(lon) &&
        lat >= 0 &&
        lat <= 90 &&
        lon >= 0 &&
        lon <= 180
      ) {
        result.latitude = latRef === "S" ? -lat : lat;
        result.longitude = lonRef === "W" ? -lon : lon;
      }
    }

    if (altMeters !== undefined && Number.isFinite(altMeters)) {
      result.altitude = altRef === 1 ? -altMeters : altMeters;
    }
  }

  return result;
}

function detectIccColorSpace(
  icc: Uint8Array | undefined,
  sharpSpace: string | undefined,
  exifColorSpace: string | undefined,
): string | undefined {
  if (icc && icc.byteLength > 0) {
    const ascii = new TextDecoder("latin1").decode(icc);
    const compactAscii = ascii.replace(/\0/g, "");
    if (/Display\s*P3/i.test(compactAscii)) return "Display P3";
    if (/Adobe\s*RGB/i.test(compactAscii)) return "Adobe RGB";
    if (/\bsRGB\b/i.test(compactAscii)) return "sRGB";
  }

  if (sharpSpace === "p3") return "Display P3";
  if (exifColorSpace) return exifColorSpace;
  if (sharpSpace === "srgb") return "sRGB";
  return undefined;
}

/**
 * Extract capture timestamp from an embedded XMP XML packet when TIFF EXIF
 * lacks DateTimeOriginal (common in edited or re-exported iOS / Lightroom photos).
 */
export function parseXmpCaptureDate(
  xmp: Uint8Array | undefined,
): string | undefined {
  if (!xmp || xmp.byteLength === 0) return undefined;
  const text = new TextDecoder("utf-8", { fatal: false }).decode(
    xmp.subarray(0, Math.min(xmp.byteLength, 131_072)),
  );
  const tagNames = [
    "exif:DateTimeOriginal",
    "photoshop:DateCreated",
    "xmp:CreateDate",
    "exif:DateTimeDigitized",
  ];
  for (const tagName of tagNames) {
    const attrRe = new RegExp(`${tagName}\\s*=\\s*["']([^"']+)["']`, "i");
    const attrMatch = text.match(attrRe);
    if (attrMatch?.[1]?.trim()) return attrMatch[1].trim();

    const elemRe = new RegExp(`<${tagName}[^>]*>([^<]+)</${tagName}>`, "i");
    const elemMatch = text.match(elemRe);
    if (elemMatch?.[1]?.trim()) return elemMatch[1].trim();
  }
  return undefined;
}

const QUICKTIME_EPOCH_OFFSET_MS = Date.UTC(1904, 0, 1, 0, 0, 0);
const MIN_PLAUSIBLE_MEDIA_MS = Date.UTC(2000, 0, 1);

function parseIsoOrQuickTimeDateString(raw: string): Date | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Normalize "+0800" -> "+08:00"
  const normalized = trimmed.replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
  const parsed = new Date(normalized);
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.getTime() < MIN_PLAUSIBLE_MEDIA_MS
  ) {
    return null;
  }
  return parsed;
}

/**
 * Extract the authentic capture timestamp from an Apple QuickTime (.mov) or
 * ISO BMFF (.mp4 / .m4v) video without requiring ffprobe/ffmpeg.
 * Prefers `com.apple.quicktime.creationdate` (includes timezone), then `©day`,
 * then `mvhd` creation_time.
 */
export function parseQuickTimeCreationDate(bytes: Uint8Array): Date | null {
  if (bytes.byteLength < 16) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  const readType = (offset: number): string =>
    String.fromCharCode(
      bytes[offset],
      bytes[offset + 1],
      bytes[offset + 2],
      bytes[offset + 3],
    );

  const walkBoxes = (
    start: number,
    end: number,
    visitor: (type: string, dataStart: number, boxEnd: number) => void,
  ) => {
    let pos = start;
    let guard = 0;
    while (pos + 8 <= end && guard < 256) {
      guard += 1;
      const size32 = view.getUint32(pos, false);
      const type = readType(pos + 4);
      let headerSize = 8;
      let boxSize = size32;
      if (size32 === 1) {
        if (pos + 16 > end) break;
        const hi = view.getUint32(pos + 8, false);
        const lo = view.getUint32(pos + 12, false);
        boxSize = hi * 4294967296 + lo;
        headerSize = 16;
      } else if (size32 === 0) {
        boxSize = end - pos;
      }
      if (boxSize < headerSize || pos + boxSize > end) break;
      visitor(type, pos + headerSize, pos + boxSize);
      pos += boxSize;
    }
  };

  let qtCreationDate: Date | null = null;
  let udtaCreationDate: Date | null = null;
  let mvhdDate: Date | null = null;

  const inspectMeta = (metaStart: number, metaEnd: number) => {
    // QuickTime `meta` may or may not have a 4-byte version/flags fullbox header
    const hasFullBoxHeader =
      metaStart + 12 <= metaEnd &&
      readType(metaStart + 4) !== "hdlr" &&
      (readType(metaStart + 8) === "hdlr" ||
        readType(metaStart + 8) === "keys" ||
        readType(metaStart + 8) === "ilst");
    const childrenStart = hasFullBoxHeader ? metaStart + 4 : metaStart;

    let creationDateKeyIndex = -1;
    let ilstRange: { start: number; end: number } | null = null;

    walkBoxes(childrenStart, metaEnd, (type, dataStart, boxEnd) => {
      if (type === "keys" && dataStart + 8 <= boxEnd) {
        const entryCount = view.getUint32(dataStart + 4, false);
        let keyPos = dataStart + 8;
        for (let i = 1; i <= Math.min(entryCount, 256); i += 1) {
          if (keyPos + 8 > boxEnd) break;
          const keySize = view.getUint32(keyPos, false);
          if (keySize < 8 || keyPos + keySize > boxEnd) break;
          const keyName = new TextDecoder("utf-8", { fatal: false }).decode(
            bytes.subarray(keyPos + 8, keyPos + keySize),
          );
          if (keyName === "com.apple.quicktime.creationdate") {
            creationDateKeyIndex = i;
          }
          keyPos += keySize;
        }
      } else if (type === "ilst") {
        ilstRange = { start: dataStart, end: boxEnd };
      }
    });

    if (creationDateKeyIndex > 0 && ilstRange) {
      const { start, end } = ilstRange as { start: number; end: number };
      let itemPos = start;
      let guard = 0;
      while (itemPos + 8 <= end && guard < 256) {
        guard += 1;
        const itemSize = view.getUint32(itemPos, false);
        const itemIndex = view.getUint32(itemPos + 4, false);
        if (itemSize < 8 || itemPos + itemSize > end) break;
        if (itemIndex === creationDateKeyIndex) {
          walkBoxes(itemPos + 8, itemPos + itemSize, (t, dStart, dEnd) => {
            if (t === "data" && dStart + 8 < dEnd) {
              const raw = new TextDecoder("utf-8", { fatal: false }).decode(
                bytes.subarray(dStart + 8, dEnd),
              );
              qtCreationDate ??= parseIsoOrQuickTimeDateString(raw);
            }
          });
        }
        itemPos += itemSize;
      }
    }
  };

  const inspectUdta = (udtaStart: number, udtaEnd: number) => {
    walkBoxes(udtaStart, udtaEnd, (type, dataStart, boxEnd) => {
      if (type === "meta") {
        inspectMeta(dataStart, boxEnd);
      } else if (
        bytes[dataStart - 4] === 0xa9 &&
        bytes[dataStart - 3] === 0x64 &&
        bytes[dataStart - 2] === 0x61 &&
        bytes[dataStart - 1] === 0x79
      ) {
        // QuickTime ©day atom: 2-byte length + 2-byte language + text
        if (dataStart + 4 < boxEnd) {
          const textLen = view.getUint16(dataStart, false);
          const textStart =
            textLen > 0 && dataStart + 4 + textLen <= boxEnd
              ? dataStart + 4
              : dataStart;
          const textEnd =
            textLen > 0 && dataStart + 4 + textLen <= boxEnd
              ? dataStart + 4 + textLen
              : boxEnd;
          const raw = new TextDecoder("utf-8", { fatal: false }).decode(
            bytes.subarray(textStart, textEnd),
          );
          udtaCreationDate ??= parseIsoOrQuickTimeDateString(raw);
        }
      }
    });
  };

  walkBoxes(0, bytes.byteLength, (topType, topStart, topEnd) => {
    if (topType !== "moov") return;
    walkBoxes(topStart, topEnd, (childType, childStart, childEnd) => {
      if (childType === "meta") {
        inspectMeta(childStart, childEnd);
      } else if (childType === "udta") {
        inspectUdta(childStart, childEnd);
      } else if (childType === "mvhd" && childStart + 12 <= childEnd) {
        const version = bytes[childStart];
        let creationSeconds = 0;
        if (version === 0 && childStart + 8 <= childEnd) {
          creationSeconds = view.getUint32(childStart + 4, false);
        } else if (version === 1 && childStart + 12 <= childEnd) {
          const hi = view.getUint32(childStart + 4, false);
          const lo = view.getUint32(childStart + 8, false);
          creationSeconds = hi * 4294967296 + lo;
        }
        if (creationSeconds > 0) {
          const ms = QUICKTIME_EPOCH_OFFSET_MS + creationSeconds * 1000;
          const maxPlausibleMs = Date.now() + 5 * 365 * 86_400_000;
          if (ms >= MIN_PLAUSIBLE_MEDIA_MS && ms <= maxPlausibleMs) {
            mvhdDate = new Date(ms);
          }
        }
      }
    });
  });

  return qtCreationDate ?? udtaCreationDate ?? mvhdDate;
}

export function parseFrontmatterImageValue(source: string): string | undefined {
  const normalized = source.replace(/^\uFEFF/, "");
  const match = normalized.match(
    /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/,
  );
  if (!match) return undefined;

  const frontmatter = match[1] ?? "";
  for (const line of frontmatter.split(/\r?\n/)) {
    const fieldMatch = line.match(/^image[ \t]*:[ \t]*(.*)$/);
    if (!fieldMatch) continue;

    const raw = fieldMatch[1].trim();
    if (!raw) return undefined;

    if (raw.startsWith("'")) {
      let end = 1;
      let unquoted = "";
      let closed = false;
      while (end < raw.length) {
        if (raw[end] === "'") {
          if (raw[end + 1] === "'") {
            unquoted += "'";
            end += 2;
            continue;
          }
          closed = true;
          end += 1;
          break;
        }
        unquoted += raw[end];
        end += 1;
      }
      if (!closed) return undefined;
      const rest = raw.slice(end).trim();
      if (rest && !rest.startsWith("#")) return undefined;
      return unquoted.trim() || undefined;
    }

    if (raw.startsWith('"')) {
      let end = 1;
      let unquoted = "";
      let closed = false;
      while (end < raw.length) {
        const ch = raw[end];
        if (ch === "\\" && end + 1 < raw.length) {
          unquoted += raw[end + 1];
          end += 2;
          continue;
        }
        if (ch === '"') {
          closed = true;
          end += 1;
          break;
        }
        unquoted += ch;
        end += 1;
      }
      if (!closed) return undefined;
      const rest = raw.slice(end).trim();
      if (rest && !rest.startsWith("#")) return undefined;
      return unquoted.trim() || undefined;
    }

    const withoutComment = raw.replace(/[ \t]+#.*$/, "").trim();
    return withoutComment || undefined;
  }

  return undefined;
}

function extractRawFrontmatterImagePath(
  markdownFilePath: string,
): string | undefined {
  if (!existsSync(markdownFilePath)) return undefined;
  try {
    return parseFrontmatterImageValue(readFileSync(markdownFilePath, "utf8"));
  } catch {
    return undefined;
  }
}

function resolveLocalImageDiskPath(
  contentFilePath: string,
  rawImagePath: string | undefined,
  rootDir = process.cwd(),
): string | undefined {
  if (!rawImagePath || /^https?:\/\//i.test(rawImagePath)) return undefined;

  const resolvedRoot = resolve(rootDir);
  const candidate = rawImagePath.startsWith("/")
    ? resolve(resolvedRoot, "public", rawImagePath.slice(1))
    : resolve(dirname(resolve(resolvedRoot, contentFilePath)), rawImagePath);

  const rel = relative(resolvedRoot, candidate);
  if (rel.startsWith("..") || !existsSync(candidate)) return undefined;
  return candidate;
}

/**
 * Inspect the original local image referenced by a moment entry on disk before
 * Astro converts it into stripped WebP derivatives.
 */
export async function inspectLocalMomentImage(
  contentFilePath: string,
  explicitRawImage?: string,
  rootDir = process.cwd(),
): Promise<LocalMomentImageMetadata> {
  const fullMarkdownPath = resolve(rootDir, contentFilePath);
  const rawImage =
    explicitRawImage ?? extractRawFrontmatterImagePath(fullMarkdownPath);
  const diskPath = resolveLocalImageDiskPath(
    contentFilePath,
    rawImage,
    rootDir,
  );

  if (!diskPath) {
    return { exif: {} };
  }

  let fileSizeBytes: number | undefined;
  try {
    fileSizeBytes = statSync(diskPath).size;
  } catch {}

  try {
    const meta = await sharp(diskPath).metadata();
    const exif = meta.exif ? parseExifBuffer(meta.exif) : {};
    if (!exif.dateTimeOriginal && meta.xmp) {
      const xmpDate = parseXmpCaptureDate(meta.xmp);
      if (xmpDate) exif.dateTimeOriginal = xmpDate;
    }
    const swappedOrientation =
      typeof meta.orientation === "number" && meta.orientation >= 5;
    const rawW = meta.width ?? exif.pixelWidth;
    const rawH = meta.height ?? exif.pixelHeight;
    const width = swappedOrientation ? rawH : rawW;
    const height = swappedOrientation ? rawW : rawH;

    const extKey = extname(diskPath).replace(/^\./, "").toLowerCase();
    const formatKey = (meta.format ?? extKey).toLowerCase();
    const format =
      FORMAT_LABELS[extKey] ??
      FORMAT_LABELS[formatKey] ??
      (formatKey ? formatKey.toUpperCase() : undefined);

    const colorSpace = detectIccColorSpace(
      meta.icc,
      meta.space,
      exif.colorSpace,
    );

    return {
      width,
      height,
      format,
      fileSizeBytes,
      colorSpace,
      exif,
    };
  } catch {
    return { fileSizeBytes, exif: {} };
  }
}
