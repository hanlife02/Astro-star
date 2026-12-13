import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { extname, join } from "node:path";
import sharp, { type Metadata } from "sharp";
import {
  parseExifBuffer,
  type LocalMomentImageMetadata,
} from "../../utils/moment-exif";
import { MOMENT_MAX_UPLOAD_BYTES } from "./settings";
import type { MomentMediaVariant } from "./store";

const ALLOWED_SHARP_FORMATS = new Set([
  "jpeg",
  "png",
  "webp",
  "avif",
  "heif",
  "tiff",
  "gif",
]);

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

const MAX_INPUT_PIXELS = 120_000_000; // 120 MP decompression bomb ceiling
const DERIVATIVE_WIDTHS = [640, 1280, 2048] as const;

export const SAFE_MOMENT_MEDIA_FILENAME_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-\d{2,4}w\.webp$/;

function detectColorSpaceFromBuffers(
  icc: Uint8Array | undefined,
  sharpSpace: string | undefined,
  exifColorSpace: string | undefined,
): string | undefined {
  if (icc && icc.byteLength > 0) {
    const ascii = new TextDecoder("latin1").decode(icc).replace(/\0/g, "");
    if (/Display\s*P3/i.test(ascii)) return "Display P3";
    if (/Adobe\s*RGB/i.test(ascii)) return "Adobe RGB";
    if (/\bsRGB\b/i.test(ascii)) return "sRGB";
  }
  if (sharpSpace === "p3") return "Display P3";
  if (exifColorSpace) return exifColorSpace;
  if (sharpSpace === "srgb") return "sRGB";
  return undefined;
}

/**
 * Validate image magic bytes via `sharp` and extract original Apple Photos
 * EXIF, ICC color profile, orientation-adjusted dimensions, format, and size.
 */
export async function inspectUploadedPhotoBuffer(
  buffer: Buffer,
  originalFilename?: string,
): Promise<
  LocalMomentImageMetadata & { displayWidth: number; displayHeight: number }
> {
  if (!buffer || buffer.byteLength === 0) {
    throw new Error("Uploaded photo file is empty");
  }
  if (buffer.byteLength > MOMENT_MAX_UPLOAD_BYTES) {
    throw new Error("Uploaded photo exceeds the 25 MB limit");
  }

  let meta: Metadata;
  try {
    meta = await sharp(buffer, {
      limitInputPixels: MAX_INPUT_PIXELS,
      failOn: "error",
    }).metadata();
  } catch {
    throw new Error(
      "Unsupported or corrupted image file. Please upload a JPEG, PNG, WebP, or AVIF photo.",
    );
  }

  const detectedFormat = (meta.format ?? "").toLowerCase();
  if (
    !ALLOWED_SHARP_FORMATS.has(detectedFormat) ||
    !meta.width ||
    !meta.height
  ) {
    throw new Error(`Unsupported image format: ${detectedFormat || "unknown"}`);
  }

  const exif = meta.exif ? parseExifBuffer(meta.exif) : {};
  const swappedOrientation =
    typeof meta.orientation === "number" && meta.orientation >= 5;
  const displayWidth = swappedOrientation ? meta.height : meta.width;
  const displayHeight = swappedOrientation ? meta.width : meta.height;

  const origExt = originalFilename
    ? extname(originalFilename).replace(/^\./, "").toLowerCase()
    : "";
  const format =
    FORMAT_LABELS[origExt] ??
    FORMAT_LABELS[detectedFormat] ??
    detectedFormat.toUpperCase();

  const colorSpace = detectColorSpaceFromBuffers(
    meta.icc,
    meta.space,
    exif.colorSpace,
  );

  return {
    width:
      exif.pixelWidth && exif.pixelHeight
        ? swappedOrientation &&
          exif.pixelWidth > exif.pixelHeight &&
          displayWidth < displayHeight
          ? exif.pixelHeight
          : exif.pixelWidth
        : displayWidth,
    height:
      exif.pixelWidth && exif.pixelHeight
        ? swappedOrientation &&
          exif.pixelWidth > exif.pixelHeight &&
          displayWidth < displayHeight
          ? exif.pixelWidth
          : exif.pixelHeight
        : displayHeight,
    displayWidth,
    displayHeight,
    format,
    fileSizeBytes: buffer.byteLength,
    colorSpace,
    exif,
  };
}

/**
 * Auto-orient and encode EXIF-stripped responsive WebP derivatives onto disk.
 * Stripping EXIF from the public derivatives guarantees private GPS coordinates
 * or serial numbers are never embedded in served image binaries.
 */
export async function processAndSaveMomentPhoto(
  buffer: Buffer,
  mediaDir: string,
  originalFilename?: string,
): Promise<{
  entryId: string;
  inspected: LocalMomentImageMetadata & {
    displayWidth: number;
    displayHeight: number;
  };
  variants: MomentMediaVariant[];
}> {
  const inspected = await inspectUploadedPhotoBuffer(buffer, originalFilename);
  const uuid = randomUUID();
  const entryId = `up-${uuid}`;

  mkdirSync(mediaDir, { recursive: true, mode: 0o700 });

  const targetWidths = Array.from(
    new Set([
      ...DERIVATIVE_WIDTHS.filter((w) => w < inspected.displayWidth),
      Math.min(2048, inspected.displayWidth),
    ]),
  ).sort((a, b) => a - b);

  const writtenPaths: string[] = [];
  const variants: MomentMediaVariant[] = [];

  try {
    for (const width of targetWidths) {
      const filename = `${uuid}-${width}w.webp`;
      const finalPath = join(mediaDir, filename);
      const tempPath = `${finalPath}.${process.pid}.tmp`;

      const encoded = await sharp(buffer, {
        limitInputPixels: MAX_INPUT_PIXELS,
      })
        .rotate() // Apply EXIF orientation & drop EXIF tags by default
        .resize({
          width,
          withoutEnlargement: true,
        })
        .webp({ quality: width >= 2000 ? 86 : 82 })
        .toBuffer();

      writeFileSync(tempPath, encoded, { mode: 0o644 });
      renameSync(tempPath, finalPath);
      writtenPaths.push(finalPath);
      variants.push({ width, filename });
    }
  } catch (error) {
    for (const filePath of writtenPaths) {
      rmSync(filePath, { force: true });
    }
    throw error;
  }

  return {
    entryId,
    inspected,
    variants,
  };
}

export function deleteMomentMediaFiles(
  mediaDir: string,
  variants: readonly MomentMediaVariant[],
) {
  for (const variant of variants) {
    if (!SAFE_MOMENT_MEDIA_FILENAME_RE.test(variant.filename)) continue;
    const filePath = join(mediaDir, variant.filename);
    if (existsSync(filePath)) {
      rmSync(filePath, { force: true });
    }
  }
}
