import type { ImageMetadata } from "astro";
import { resolveContentDates } from "./content-dates.ts";
import {
  CONTENT_TIME_ZONE,
  getContentDateKey,
  parseContentLocalDateString,
  toContentIsoString,
} from "./content-time-zone.ts";
import type { LocalMomentImageMetadata } from "./moment-exif.ts";

export type MomentAspect = "landscape" | "portrait" | "square" | "wide";
export type MomentAspectInput = "auto" | MomentAspect;

export const MOMENT_MIN_DISPLAY_RATIO = 0.6;
export const MOMENT_MAX_DISPLAY_RATIO = 2.6;
export const MOMENT_SMALL_IMAGE_THRESHOLD_PX = 520;
const MOMENT_SMALL_IMAGE_MAX_UPSCALE = 1.25;
const MOMENT_MASONRY_CARD_CHROME_UNITS = 0.075;

export interface MomentFrontmatterMetadata {
  alt?: string;
  caption?: string;
  takenAt?: string | Date;
  createdAt?: string | Date;
  location?: string;
  coordinates?: string;
  latitude?: number;
  longitude?: number;
  altitude?: number | string;
  device?: string;
  camera?: string;
  lens?: string;
  focalLength?: number | string;
  aperture?: number | string;
  shutter?: number | string;
  iso?: number | string;
  ev?: number | string;
  dimensions?: string;
  megapixels?: number | string;
  format?: string;
  fileSize?: string;
  colorSpace?: string;
  hdr?: boolean;
  livePhoto?: boolean;
  raw?: boolean;
  mode?: string;
  album?: string;
  featured?: boolean;
  aspect?: MomentAspectInput;
}

export interface MomentItemInput extends MomentFrontmatterMetadata {
  id: string;
  title: string;
  body?: string;
  date: Date | null;
  hasTime?: boolean;
  createdAtMs?: number;
  image: ImageMetadata | string;
  srcSet?: string;
  fullSrc: string;
  liveVideoSrc?: string;
  removable?: boolean;
  width?: number;
  height?: number;
  localMeta?: LocalMomentImageMetadata;
}

export interface MomentItem {
  id: string;
  title: string;
  alt: string;
  caption: string;
  date: Date | null;
  dateIso: string;
  displayTimestamp: string;
  location: string;
  coordinates: string;
  altitude: string;
  device: string;
  lens: string;
  iso: string;
  focalLength: string;
  ev: string;
  aperture: string;
  shutter: string;
  megapixels: string;
  dimensions: string;
  format: string;
  fileSize: string;
  colorSpace: string;
  badges: string[];
  album: string;
  featured: boolean;
  aspect: MomentAspect;
  displayRatio: number;
  hasIntrinsicRatio: boolean;
  isTallClamped: boolean;
  maxRenderWidth?: number;
  orderIndex: number;
  columnIndex: number;
  image: ImageMetadata | string;
  srcSet?: string;
  fullSrc: string;
  liveVideoSrc?: string;
  removable?: boolean;
  width?: number;
  height?: number;
}

export interface MomentMonthGroup {
  key: string;
  year: string;
  month: string;
  label: string;
  count: number;
  items: MomentItem[];
  columns: MomentItem[][];
}

export interface MomentArchive {
  items: MomentItem[];
  columns: MomentItem[][];
  groups: MomentMonthGroup[];
  totalCount: number;
}

const momentTimeFormatter = new Intl.DateTimeFormat("en-US", {
  hour: "2-digit",
  hourCycle: "h23",
  minute: "2-digit",
  timeZone: CONTENT_TIME_ZONE,
});

function hasTimeInInput(value?: string | Date): boolean {
  if (!value) return false;
  if (typeof value === "string") {
    return /\d{1,2}:\d{2}/.test(value);
  }
  return !(
    value.getUTCHours() === 0 &&
    value.getUTCMinutes() === 0 &&
    value.getUTCSeconds() === 0 &&
    value.getUTCMilliseconds() === 0
  );
}

/** Parse EXIF `YYYY:MM:DD HH:MM:SS` or ISO-8601 (+ optional offset) into a valid Date. */
export function parseExifDateTime(
  exifDateTime?: string,
  offsetTime?: string,
): Date | null {
  if (!exifDateTime) return null;
  const trimmed = exifDateTime.trim();
  const match = trimmed.match(
    /^(\d{4})[:-](\d{2})[:-](\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?)?$/i,
  );
  if (!match) return null;

  const [, y, m, d, hh = "00", mm = "00", ss = "00", inlineTz] = match;
  const rawTz = inlineTz ?? offsetTime?.trim();
  if (rawTz) {
    const normalizedTz =
      rawTz.toUpperCase() === "Z"
        ? "Z"
        : rawTz.replace(/^([+-]\d{2})(\d{2})$/, "$1:$2");
    if (normalizedTz === "Z" || /^[+-]\d{2}:\d{2}$/.test(normalizedTz)) {
      const parsed = new Date(
        `${y}-${m}-${d}T${hh}:${mm}:${ss}${normalizedTz}`,
      );
      return Number.isNaN(parsed.getTime()) ? null : parsed;
    }
  }

  return parseContentLocalDateString(`${y}-${m}-${d} ${hh}:${mm}:${ss}`);
}

export function resolveMomentDateInfo(
  data: { takenAt?: string | Date; createdAt?: string | Date },
  gitTimestamps: { createdAt: Date | null; updatedAt: Date | null },
  exif?: { dateTimeOriginal?: string; offsetTimeOriginal?: string },
): { date: Date | null; hasTime: boolean } {
  const takenDate = resolveContentDates(
    { createdAt: data.takenAt },
    { createdAt: null, updatedAt: null },
  ).createdAt;
  if (takenDate) {
    return { date: takenDate, hasTime: hasTimeInInput(data.takenAt) };
  }

  const exifDate = parseExifDateTime(
    exif?.dateTimeOriginal,
    exif?.offsetTimeOriginal,
  );
  if (exifDate) {
    return {
      date: exifDate,
      hasTime: hasTimeInInput(exif?.dateTimeOriginal),
    };
  }

  const explicitCreated = resolveContentDates(
    { createdAt: data.createdAt },
    { createdAt: null, updatedAt: null },
  ).createdAt;
  if (explicitCreated) {
    return { date: explicitCreated, hasTime: hasTimeInInput(data.createdAt) };
  }

  const fallback = gitTimestamps.createdAt ?? gitTimestamps.updatedAt;
  return { date: fallback, hasTime: false };
}

/**
 * Resolve the primary capture/publish date for a moment entry, preferring
 * `takenAt`, then EXIF `DateTimeOriginal`, then `createdAt`, then git timestamps.
 */
export function resolveMomentDate(
  data: { takenAt?: string | Date; createdAt?: string | Date },
  gitTimestamps: { createdAt: Date | null; updatedAt: Date | null },
  exif?: { dateTimeOriginal?: string; offsetTimeOriginal?: string },
): Date | null {
  return resolveMomentDateInfo(data, gitTimestamps, exif).date;
}

/** Format a moment date as `YYYY.MM.DD` or `YYYY.MM.DD HH:mm` in site time zone. */
export function formatMomentTimestamp(date: Date, includeTime = false): string {
  const datePart = getContentDateKey(date).replace(/-/g, ".");
  if (!includeTime) return datePart;
  return `${datePart} ${momentTimeFormatter.format(date)}`;
}

/**
 * Extract plain display caption from frontmatter `caption` or stripped markdown
 * body text.
 */
export function extractMomentCaption(caption?: string, body?: string): string {
  const explicit = caption?.trim();
  if (explicit) return explicit;

  if (!body) return "";

  return body
    .replace(/^\s*(?:import|export)\s.+$/gmu, " ")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_~>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function formatCameraModel(make?: string, model?: string): string {
  const cleanMake = make?.trim() ?? "";
  const cleanModel = model?.trim() ?? "";
  if (!cleanMake) return cleanModel;
  if (!cleanModel) return cleanMake;
  if (cleanModel.toLowerCase().startsWith(cleanMake.toLowerCase())) {
    return cleanModel;
  }
  const normalizedMake =
    cleanMake === cleanMake.toUpperCase() && cleanMake.length > 4
      ? cleanMake.charAt(0) + cleanMake.slice(1).toLowerCase()
      : cleanMake;
  return `${normalizedMake} ${cleanModel}`;
}

export function formatIso(value?: number | string): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "number") {
    return Number.isFinite(value) && value > 0
      ? `ISO ${Math.round(value)}`
      : "";
  }
  const trimmed = value.trim();
  if (!trimmed) return "";
  return /^iso\b/i.test(trimmed)
    ? trimmed.replace(/^iso\s*/i, "ISO ")
    : `ISO ${trimmed}`;
}

export function formatFocalLength(value?: number | string): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return "";
    const rounded = Number.isInteger(value)
      ? String(value)
      : value.toFixed(1).replace(/\.0$/, "");
    return `${rounded} mm`;
  }
  const trimmed = value.trim();
  if (!trimmed) return "";
  const numericMatch = trimmed.match(/^(\d+(?:\.\d+)?)\s*(?:mm)?$/i);
  if (numericMatch) return `${numericMatch[1]} mm`;
  return trimmed;
}

export function formatExposureBias(value?: number | string): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "";
    const rounded = Math.round(value * 10) / 10;
    if (Object.is(rounded, -0) || rounded === 0) return "0 ev";
    const sign = rounded > 0 ? "+" : "";
    return `${sign}${rounded} ev`;
  }
  const trimmed = value.trim();
  if (!trimmed) return "";
  const numericMatch = trimmed.match(/^([+-]?\d+(?:\.\d+)?)\s*(?:ev)?$/i);
  if (numericMatch) {
    const num = Number(numericMatch[1]);
    if (num === 0) return "0 ev";
    const prefix =
      num > 0 && !numericMatch[1].startsWith("+")
        ? `+${numericMatch[1]}`
        : numericMatch[1];
    return `${prefix} ev`;
  }
  return trimmed;
}

export function formatAperture(value?: number | string): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return "";
    const formatted = Number(value.toFixed(2)).toString();
    return `ƒ/${formatted}`;
  }
  const trimmed = value.trim();
  if (!trimmed) return "";
  const match = trimmed.match(/^(?:[fƒ]\s*\/?\s*)?(\d+(?:\.\d+)?)$/i);
  if (match) return `ƒ/${match[1]}`;
  return trimmed.replace(/^f\//i, "ƒ/");
}

export function formatShutterSpeed(value?: number | string): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return "";
    if (value >= 1) {
      const secs = Number(value.toFixed(1)).toString();
      return `${secs} s`;
    }
    const reciprocal = Math.round(1 / value);
    if (reciprocal >= 2) return `1/${reciprocal} s`;
    return `${Number(value.toFixed(2))} s`;
  }
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (/^\d+\/\d+$/.test(trimmed) || /^\d+(?:\.\d+)?$/.test(trimmed)) {
    return `${trimmed} s`;
  }
  return trimmed.replace(/(\d)\s*s(?:ec)?$/i, "$1 s");
}

export function formatDimensions(
  width?: number,
  height?: number,
  explicit?: string,
): string {
  const cleanExplicit = explicit?.trim();
  if (cleanExplicit) {
    return cleanExplicit.replace(/\s*[xX×]\s*/g, " × ");
  }
  if (width && height && width > 0 && height > 0) {
    return `${Math.round(width)} × ${Math.round(height)}`;
  }
  return "";
}

export function formatMegapixels(
  width?: number,
  height?: number,
  explicit?: number | string,
): string {
  if (explicit !== undefined && explicit !== null) {
    if (
      typeof explicit === "number" &&
      Number.isFinite(explicit) &&
      explicit > 0
    ) {
      return `${Number(explicit.toFixed(1))} MP`;
    }
    const trimmed = String(explicit).trim();
    if (trimmed) {
      return /mp$/i.test(trimmed)
        ? trimmed.replace(/\s*mp$/i, " MP")
        : `${trimmed} MP`;
    }
  }
  if (!width || !height || width <= 0 || height <= 0) return "";
  const mp = (width * height) / 1_000_000;
  if (mp >= 9.95) return `${Math.round(mp)} MP`;
  if (mp >= 0.1) return `${Number(mp.toFixed(1))} MP`;
  return "";
}

export function formatFileSize(bytes?: number, explicit?: string): string {
  const cleanExplicit = explicit?.trim();
  if (cleanExplicit) return cleanExplicit;
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function formatGpsCoordinates(
  latitude?: number,
  longitude?: number,
  explicit?: string,
): string {
  const cleanExplicit = explicit?.trim();
  if (cleanExplicit) return cleanExplicit;
  if (
    latitude === undefined ||
    longitude === undefined ||
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude)
  ) {
    return "";
  }
  const latDir = latitude >= 0 ? "N" : "S";
  const lonDir = longitude >= 0 ? "E" : "W";
  return `${Math.abs(latitude).toFixed(4)}° ${latDir}, ${Math.abs(longitude).toFixed(4)}° ${lonDir}`;
}

export function formatAltitude(
  meters?: number,
  explicit?: number | string,
): string {
  if (explicit !== undefined && explicit !== null) {
    if (typeof explicit === "number" && Number.isFinite(explicit)) {
      return `${Math.round(explicit)} m`;
    }
    const trimmed = String(explicit).trim();
    if (trimmed) {
      return /^-?\d+(?:\.\d+)?$/.test(trimmed) ? `${trimmed} m` : trimmed;
    }
  }
  if (meters === undefined || !Number.isFinite(meters)) return "";
  return `${Math.round(meters)} m`;
}

const EXPLICIT_ASPECT_RATIOS: Record<MomentAspect, number> = {
  wide: 16 / 10,
  landscape: 4 / 3,
  portrait: 4 / 5,
  square: 1,
};

/**
 * Clamp an intrinsic width/height ratio into the Masonry safe display range so
 * standard camera, phone, square, and panoramic photos render uncropped while
 * extreme long screenshots or thin banners stay readable.
 */
export function clampMomentDisplayRatio(ratio: number): number {
  if (!Number.isFinite(ratio) || ratio <= 0) {
    return Number(EXPLICIT_ASPECT_RATIOS.landscape.toFixed(4));
  }
  const clamped = Math.min(
    MOMENT_MAX_DISPLAY_RATIO,
    Math.max(MOMENT_MIN_DISPLAY_RATIO, ratio),
  );
  return Number(clamped.toFixed(4));
}

/**
 * Resolve the continuous frame aspect ratio (`width / height`) for Masonry
 * cards, honoring explicit non-`auto` frontmatter overrides when specified.
 */
export function resolveMomentDisplayRatio(
  aspect: MomentAspectInput | undefined,
  width: number | undefined,
  height: number | undefined,
): {
  displayRatio: number;
  hasIntrinsicRatio: boolean;
  isTallClamped: boolean;
} {
  if (aspect && aspect !== "auto") {
    return {
      displayRatio: Number(EXPLICIT_ASPECT_RATIOS[aspect].toFixed(4)),
      hasIntrinsicRatio: true,
      isTallClamped: false,
    };
  }

  if (width && height && width > 0 && height > 0) {
    const rawRatio = width / height;
    return {
      displayRatio: clampMomentDisplayRatio(rawRatio),
      hasIntrinsicRatio: true,
      isTallClamped: rawRatio < MOMENT_MIN_DISPLAY_RATIO - 1e-4,
    };
  }

  return {
    displayRatio: Number(EXPLICIT_ASPECT_RATIOS.landscape.toFixed(4)),
    hasIntrinsicRatio: false,
    isTallClamped: false,
  };
}

/**
 * Determine the semantic card aspect category from explicit frontmatter or
 * intrinsic image dimensions.
 */
export function resolveMomentAspect(
  aspect: MomentAspectInput | undefined,
  width: number | undefined,
  height: number | undefined,
  featured = false,
): MomentAspect {
  if (aspect && aspect !== "auto") {
    return aspect;
  }

  if (width && height && width > 0 && height > 0) {
    const ratio = width / height;
    if (ratio >= 1.55) return "wide";
    if (ratio >= 1.15) return featured ? "wide" : "landscape";
    if (ratio <= 0.88) return "portrait";
    return "square";
  }

  return featured ? "wide" : "landscape";
}

/**
 * Distribute chronological photos across shortest-height Masonry columns so
 * reading order flows left-to-right from the top while column heights stay
 * balanced across arbitrary portrait, square, landscape, and panoramic ratios.
 */
export function assignMomentMasonryLayout(
  items: readonly MomentItem[],
  maxColumns = 3,
  preserveOrderIndex = false,
): { items: MomentItem[]; columns: MomentItem[][] } {
  if (items.length === 0) {
    return { items: [], columns: [] };
  }

  const columnCount = Math.max(1, Math.min(maxColumns, items.length));
  const columns: MomentItem[][] = Array.from({ length: columnCount }, () => []);
  const columnHeights = new Array<number>(columnCount).fill(0);
  const arranged: MomentItem[] = [];

  items.forEach((item, localIndex) => {
    let targetCol = 0;
    for (let col = 1; col < columnCount; col += 1) {
      if (columnHeights[col] < columnHeights[targetCol] - 1e-6) {
        targetCol = col;
      }
    }

    const ratio =
      Number.isFinite(item.displayRatio) && item.displayRatio > 0
        ? item.displayRatio
        : EXPLICIT_ASPECT_RATIOS[item.aspect];
    columnHeights[targetCol] += 1 / ratio + MOMENT_MASONRY_CARD_CHROME_UNITS;

    const placed: MomentItem = {
      ...item,
      orderIndex: preserveOrderIndex ? item.orderIndex : localIndex,
      columnIndex: targetCol,
    };
    columns[targetCol].push(placed);
    arranged.push(placed);
  });

  return { items: arranged, columns };
}

/**
 * Group chronologically sorted Moment items by Year-Month (`YYYY.MM`) in the
 * site time zone, assigning balanced Masonry columns per group while preserving
 * each item's global `orderIndex` for Lightbox navigation.
 */
export function groupMomentItemsByMonth(
  items: readonly MomentItem[],
  maxColumns = 3,
): MomentMonthGroup[] {
  if (items.length === 0) return [];

  const buckets = new Map<
    string,
    { year: string; month: string; label: string; items: MomentItem[] }
  >();

  for (const item of items) {
    let key = "undated";
    let year = "";
    let month = "";
    let label = "Undated";
    if (item.date && !Number.isNaN(item.date.getTime())) {
      const dateKey = getContentDateKey(item.date); // YYYY-MM-DD
      year = dateKey.slice(0, 4);
      month = dateKey.slice(5, 7);
      key = `${year}-${month}`;
      label = `${year}.${month}`;
    }

    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { year, month, label, items: [] };
      buckets.set(key, bucket);
    }
    bucket.items.push(item);
  }

  return Array.from(buckets.entries()).map(([key, bucket]) => {
    const { items: laidOutItems, columns } = assignMomentMasonryLayout(
      bucket.items,
      maxColumns,
      true,
    );
    return {
      key,
      year: bucket.year,
      month: bucket.month,
      label: bucket.label,
      count: laidOutItems.length,
      items: laidOutItems,
      columns,
    };
  });
}

function parseExplicitDimensionPair(
  dimensions?: string,
): { width: number; height: number } | null {
  if (!dimensions) return null;
  const match = dimensions.trim().match(/^(\d{2,6})\s*[xX×]\s*(\d{2,6})$/);
  if (!match) return null;
  return { width: Number(match[1]), height: Number(match[2]) };
}

/**
 * Sort moment entries newest-first, merge frontmatter with extracted EXIF /
 * local file metadata, and assign continuous editorial grid spans.
 */
export function buildMomentArchive(
  inputs: readonly MomentItemInput[],
): MomentArchive {
  const sorted = [...inputs].sort((a, b) => {
    const aTime =
      a.date && !Number.isNaN(a.date.getTime()) ? a.date.getTime() : -1;
    const bTime =
      b.date && !Number.isNaN(b.date.getTime()) ? b.date.getTime() : -1;

    if (bTime !== aTime) return bTime - aTime;
    const aCreated = a.createdAtMs ?? -1;
    const bCreated = b.createdAtMs ?? -1;
    if (bCreated !== aCreated) return bCreated - aCreated;
    return a.id.localeCompare(b.id, "en-US");
  });

  const baseItems: MomentItem[] = sorted.map((entry) => {
    const validDate =
      entry.date && !Number.isNaN(entry.date.getTime()) ? entry.date : null;
    const featured = Boolean(entry.featured);
    const localMeta = entry.localMeta;
    const exif = localMeta?.exif;

    const intrinsicWidth =
      typeof entry.image !== "string" ? entry.image.width : entry.width;
    const intrinsicHeight =
      typeof entry.image !== "string" ? entry.image.height : entry.height;
    const explicitDims = parseExplicitDimensionPair(entry.dimensions);

    const specWidth =
      explicitDims?.width ??
      exif?.pixelWidth ??
      localMeta?.width ??
      intrinsicWidth;
    const specHeight =
      explicitDims?.height ??
      exif?.pixelHeight ??
      localMeta?.height ??
      intrinsicHeight;

    const actualPixelWidth =
      typeof entry.image !== "string"
        ? entry.image.width
        : (localMeta?.width ?? entry.width);
    const actualPixelHeight =
      typeof entry.image !== "string"
        ? entry.image.height
        : (localMeta?.height ?? entry.height);

    const aspectWidth = actualPixelWidth ?? specWidth;
    const aspectHeight = actualPixelHeight ?? specHeight;

    const { displayRatio, hasIntrinsicRatio, isTallClamped } =
      resolveMomentDisplayRatio(entry.aspect, aspectWidth, aspectHeight);

    const maxRenderWidth =
      actualPixelWidth &&
      actualPixelHeight &&
      actualPixelWidth > 0 &&
      actualPixelWidth < MOMENT_SMALL_IMAGE_THRESHOLD_PX
        ? Math.round(actualPixelWidth * MOMENT_SMALL_IMAGE_MAX_UPSCALE)
        : undefined;

    const title = entry.title.trim();
    const format = (entry.format?.trim() || localMeta?.format || "").trim();

    const badges: string[] = [];
    if (entry.livePhoto || entry.liveVideoSrc) badges.push("LIVE");
    if (entry.hdr) badges.push("HDR");
    if (entry.raw || /^(?:pro)?raw$|^dng$/i.test(format)) {
      badges.push(/^proraw$/i.test(format) ? "ProRAW" : "RAW");
    }
    if (entry.mode?.trim()) badges.push(entry.mode.trim());

    const device =
      entry.device?.trim() ||
      entry.camera?.trim() ||
      formatCameraModel(exif?.make, exif?.model);
    const lens = (entry.lens?.trim() || exif?.lensModel || "").trim();

    const focalSource =
      entry.focalLength ?? exif?.focalLengthIn35mm ?? exif?.focalLength;

    return {
      id: entry.id,
      title,
      alt: entry.alt?.trim() || title,
      caption: extractMomentCaption(entry.caption, entry.body),
      date: validDate,
      dateIso: validDate ? toContentIsoString(validDate) : "",
      displayTimestamp: validDate
        ? formatMomentTimestamp(validDate, Boolean(entry.hasTime))
        : "",
      location: entry.location?.trim() ?? "",
      coordinates: formatGpsCoordinates(
        entry.latitude ?? exif?.latitude,
        entry.longitude ?? exif?.longitude,
        entry.coordinates,
      ),
      altitude: formatAltitude(exif?.altitude, entry.altitude),
      device,
      lens,
      iso: formatIso(entry.iso ?? exif?.iso),
      focalLength: formatFocalLength(focalSource),
      ev: formatExposureBias(entry.ev ?? exif?.exposureBias),
      aperture: formatAperture(entry.aperture ?? exif?.fNumber),
      shutter: formatShutterSpeed(entry.shutter ?? exif?.exposureTime),
      megapixels: formatMegapixels(specWidth, specHeight, entry.megapixels),
      dimensions: formatDimensions(specWidth, specHeight, entry.dimensions),
      format,
      fileSize: formatFileSize(localMeta?.fileSizeBytes, entry.fileSize),
      colorSpace: (
        entry.colorSpace?.trim() ||
        localMeta?.colorSpace ||
        ""
      ).trim(),
      badges,
      album: entry.album?.trim() ?? "",
      featured,
      aspect: resolveMomentAspect(
        entry.aspect,
        aspectWidth,
        aspectHeight,
        featured,
      ),
      displayRatio,
      hasIntrinsicRatio,
      isTallClamped,
      maxRenderWidth,
      orderIndex: 0,
      columnIndex: 0,
      image: entry.image,
      srcSet: entry.srcSet,
      fullSrc: entry.fullSrc,
      liveVideoSrc: entry.liveVideoSrc || undefined,
      removable: Boolean(entry.removable),
      width: aspectWidth,
      height: aspectHeight,
    };
  });

  const { items, columns } = assignMomentMasonryLayout(baseItems);
  const groups = groupMomentItemsByMonth(items);

  return {
    items,
    columns,
    groups,
    totalCount: items.length,
  };
}
