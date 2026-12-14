import type { APIRoute } from "astro";
import {
  jsonReply,
  readBoundedBytes,
  readBoundedFormData,
  requireAuthenticatedMomentRead,
  requireAuthenticatedMomentUpload,
  requireAuthenticatedMomentWrite,
} from "../../../server/moment/http";
import {
  deleteMomentMediaFiles,
  deleteMomentSingleMediaFile,
  extractEmbeddedMotionPhotoVideo,
  processAndSaveMomentPhoto,
  saveMomentLiveVideo,
} from "../../../server/moment/media";
import { MOMENT_MAX_MULTIPART_BYTES } from "../../../server/moment/settings";
import type { StoredUploadedMomentEntry } from "../../../server/moment/store";
import { CONTENT_TIME_ZONE } from "../../../utils/content-time-zone";
import {
  formatAltitude,
  formatAperture,
  formatCameraModel,
  formatDimensions,
  formatExposureBias,
  formatFileSize,
  formatFocalLength,
  formatGpsCoordinates,
  formatIso,
  formatMegapixels,
  formatMomentTimestamp,
  formatShutterSpeed,
  resolveMomentDateInfo,
} from "../../../utils/moment";

export const prerender = false;

const localInputFormatter = new Intl.DateTimeFormat("en-CA", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
  timeZone: CONTENT_TIME_ZONE,
});

function formatTakenAtInput(ms: number): string {
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return "";
  const parts = Object.fromEntries(
    localInputFormatter
      .formatToParts(date)
      .filter((p) => p.type !== "literal")
      .map((p) => [p.type, p.value]),
  ) as Record<"year" | "month" | "day" | "hour" | "minute" | "second", string>;
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
}

function serializeEditableEntry(entry: StoredUploadedMomentEntry) {
  const sortedVariants = [...entry.variants].sort((a, b) => a.width - b.width);
  const thumbVariant = sortedVariants[0];
  return {
    id: entry.id,
    title: entry.title,
    alt: entry.alt,
    caption: entry.caption,
    takenAtMs: entry.takenAtMs,
    takenAtInput: formatTakenAtInput(entry.takenAtMs),
    displayTimestamp: formatMomentTimestamp(
      new Date(entry.takenAtMs),
      entry.hasTime,
    ),
    hasTime: entry.hasTime,
    location: entry.location,
    coordinates: entry.coordinates,
    altitude: entry.altitude,
    device: entry.device,
    lens: entry.lens,
    iso: entry.iso,
    focalLength: entry.focalLength,
    ev: entry.ev,
    aperture: entry.aperture,
    shutter: entry.shutter,
    dimensions: entry.dimensions,
    megapixels: entry.megapixels,
    format: entry.format,
    fileSize: entry.fileSize,
    colorSpace: entry.colorSpace,
    hdr: entry.hdr,
    livePhoto: entry.livePhoto || Boolean(entry.liveVideoFilename),
    liveVideoSrc: entry.liveVideoFilename
      ? `/api/moment/media/${entry.liveVideoFilename}`
      : "",
    raw: entry.raw,
    mode: entry.mode,
    album: entry.album,
    featured: entry.featured,
    aspect: entry.aspect,
    thumbSrc: thumbVariant ? `/api/moment/media/${thumbVariant.filename}` : "",
  };
}

export const GET: APIRoute = (context) => {
  const auth = requireAuthenticatedMomentRead(context);
  if (!auth.ok) return auth.response;

  const targetId = context.url.searchParams.get("id")?.trim() || "";
  if (targetId) {
    const entry = auth.store.getEntry(targetId);
    if (!entry) {
      return jsonReply({ message: "Photo entry not found." }, 404);
    }
    return jsonReply({ entry: serializeEditableEntry(entry) });
  }

  const entries = auth.store.listEntries().map(serializeEditableEntry);
  return jsonReply({ entries });
};

const VALID_ASPECTS = new Set([
  "auto",
  "landscape",
  "portrait",
  "square",
  "wide",
]);

const UPLOADED_ID_RE = /^up-[0-9a-f-]{36}$/;

function readFormString(form: FormData, key: string, maxLen = 500): string {
  const value = form.get(key);
  return typeof value === "string" ? value.trim().slice(0, maxLen) : "";
}

function readFormBoolean(form: FormData, key: string): boolean {
  const value = form.get(key);
  return value === "true" || value === "1" || value === "on";
}

function readOptionalFormBoolean(
  form: FormData,
  key: string,
): boolean | undefined {
  if (!form.has(key)) return undefined;
  return readFormBoolean(form, key);
}

function deriveFallbackTitle(filename: string, captureDate: Date): string {
  const stem = filename
    .replace(/\.[^.]+$/, "")
    .replace(/[_-]+/g, " ")
    .trim();
  if (stem && !/^(?:image|photo|blob|file)$/i.test(stem)) {
    return stem.slice(0, 160);
  }
  return formatMomentTimestamp(captureDate, true);
}

export const POST: APIRoute = async (context) => {
  const auth = requireAuthenticatedMomentUpload(context);
  if (!auth.ok) return auth.response;

  const formData = await readBoundedFormData(
    context.request,
    MOMENT_MAX_MULTIPART_BYTES,
  );
  if (formData === "too-large") {
    return jsonReply(
      { message: "Uploaded media exceeds the 29 MB combined limit." },
      413,
    );
  }
  if (!formData) {
    return jsonReply({ message: "Invalid multipart form upload." }, 400);
  }

  const photo = formData.get("photo");
  if (!(photo instanceof File) || photo.size === 0) {
    return jsonReply({ message: "Missing photo file." }, 400);
  }

  const rawTitle = readFormString(formData, "title", 160);
  if (!rawTitle && auth.mode === "session") {
    return jsonReply({ message: "Photo title is required." }, 400);
  }

  const liveVideoField = formData.get("liveVideo");
  const liveVideoFile =
    liveVideoField instanceof File && liveVideoField.size > 0
      ? liveVideoField
      : null;

  let savedVariants: Array<{ width: number; filename: string }> = [];
  let savedLiveVideoFilename = "";

  try {
    const buffer = Buffer.from(await photo.arrayBuffer());
    const { entryId, inspected, variants } = await processAndSaveMomentPhoto(
      buffer,
      auth.settings.mediaDir,
      photo.name,
    );
    savedVariants = variants;

    let videoCreationDate: Date | null = null;
    if (liveVideoFile) {
      const videoBuffer = Buffer.from(await liveVideoFile.arrayBuffer());
      const savedVideo = saveMomentLiveVideo(
        videoBuffer,
        auth.settings.mediaDir,
        entryId,
        liveVideoFile.name,
        liveVideoFile.type,
      );
      savedLiveVideoFilename = savedVideo.filename;
      videoCreationDate = savedVideo.creationDate;
    } else {
      const embeddedVideo = extractEmbeddedMotionPhotoVideo(buffer);
      if (embeddedVideo) {
        const savedVideo = saveMomentLiveVideo(
          embeddedVideo,
          auth.settings.mediaDir,
          entryId,
          "motion.mp4",
          "video/mp4",
        );
        savedLiveVideoFilename = savedVideo.filename;
        videoCreationDate = savedVideo.creationDate;
      }
    }

    const exif = inspected.exif;
    const nowDate = new Date();
    const takenAtInput = readFormString(formData, "takenAt", 64);
    const { date: primaryDate, hasTime: primaryHasTime } =
      resolveMomentDateInfo(
        { takenAt: takenAtInput || undefined },
        { createdAt: null, updatedAt: null },
        exif,
      );
    const resolvedDate = primaryDate ?? videoCreationDate ?? nowDate;
    const resolvedHasTime = primaryDate
      ? primaryHasTime
      : Boolean(videoCreationDate || true);

    const title = rawTitle || deriveFallbackTitle(photo.name, resolvedDate);

    // Privacy-first default: exact GPS coordinates are omitted unless explicitly opted in
    const includeGps = readFormBoolean(formData, "includeGps");
    const explicitCoords = readFormString(formData, "coordinates", 120);
    const latitude = includeGps ? (exif.latitude ?? null) : null;
    const longitude = includeGps ? (exif.longitude ?? null) : null;
    const coordinates = includeGps
      ? formatGpsCoordinates(
          exif.latitude,
          exif.longitude,
          explicitCoords || undefined,
        )
      : "";
    const altitude = includeGps
      ? formatAltitude(
          exif.altitude,
          readFormString(formData, "altitude", 48) || undefined,
        )
      : "";

    const rawAspect = readFormString(formData, "aspect", 24) || "auto";
    const aspect = (VALID_ASPECTS.has(rawAspect) ? rawAspect : "auto") as
      | "auto"
      | "landscape"
      | "portrait"
      | "square"
      | "wide";

    const explicitFormat = readFormString(formData, "format", 32);
    const format = explicitFormat || inspected.format || "WebP";

    auth.store.insertEntry({
      id: entryId,
      title,
      alt: readFormString(formData, "alt", 280) || title,
      caption: readFormString(formData, "caption", 1200),
      takenAtMs: resolvedDate.getTime(),
      hasTime: resolvedHasTime,
      location: readFormString(formData, "location", 160),
      coordinates,
      latitude,
      longitude,
      altitude,
      device:
        readFormString(formData, "device", 120) ||
        formatCameraModel(exif.make, exif.model),
      lens: readFormString(formData, "lens", 160) || exif.lensModel || "",
      iso: formatIso(readFormString(formData, "iso", 32) || exif.iso),
      focalLength: formatFocalLength(
        readFormString(formData, "focalLength", 32) ||
          exif.focalLengthIn35mm ||
          exif.focalLength,
      ),
      ev: formatExposureBias(
        readFormString(formData, "ev", 32) || exif.exposureBias,
      ),
      aperture: formatAperture(
        readFormString(formData, "aperture", 32) || exif.fNumber,
      ),
      shutter: formatShutterSpeed(
        readFormString(formData, "shutter", 32) || exif.exposureTime,
      ),
      dimensions: formatDimensions(
        inspected.width,
        inspected.height,
        readFormString(formData, "dimensions", 48) || undefined,
      ),
      megapixels: formatMegapixels(
        inspected.width,
        inspected.height,
        readFormString(formData, "megapixels", 32) || undefined,
      ),
      format,
      fileSize: formatFileSize(
        inspected.fileSizeBytes,
        readFormString(formData, "fileSize", 32) || undefined,
      ),
      colorSpace:
        readFormString(formData, "colorSpace", 48) ||
        inspected.colorSpace ||
        "",
      hdr: readFormBoolean(formData, "hdr"),
      livePhoto:
        readFormBoolean(formData, "livePhoto") ||
        Boolean(savedLiveVideoFilename),
      liveVideoFilename: savedLiveVideoFilename,
      raw:
        readFormBoolean(formData, "raw") || /^(?:pro)?raw$|^dng$/i.test(format),
      mode: readFormString(formData, "mode", 48),
      album: readFormString(formData, "album", 64),
      featured: readFormBoolean(formData, "featured"),
      aspect,
      displayWidth: inspected.displayWidth,
      displayHeight: inspected.displayHeight,
      variants,
    });

    return jsonReply(
      {
        ok: true,
        id: entryId,
        liveVideo: Boolean(savedLiveVideoFilename),
        takenAtMs: resolvedDate.getTime(),
      },
      201,
    );
  } catch (error) {
    deleteMomentMediaFiles(
      auth.settings.mediaDir,
      savedVariants,
      savedLiveVideoFilename,
    );
    return jsonReply(
      {
        message:
          error instanceof Error ? error.message : "Failed to save photo.",
      },
      400,
    );
  }
};

export const PATCH: APIRoute = async (context) => {
  const auth = requireAuthenticatedMomentWrite(context);
  if (!auth.ok) return auth.response;

  const contentType = (
    context.request.headers.get("content-type") ?? ""
  ).toLowerCase();

  let id = "";
  let title: string | undefined;
  let caption: string | undefined;
  let location: string | undefined;
  let coordinates: string | undefined;
  let altitude: string | undefined;
  let device: string | undefined;
  let lens: string | undefined;
  let iso: string | undefined;
  let focalLength: string | undefined;
  let ev: string | undefined;
  let aperture: string | undefined;
  let shutter: string | undefined;
  let format: string | undefined;
  let colorSpace: string | undefined;
  let mode: string | undefined;
  let album: string | undefined;
  let aspect: StoredUploadedMomentEntry["aspect"] | undefined;
  let takenAtInput: string | undefined;
  let featured: boolean | undefined;
  let hdr: boolean | undefined;
  let raw: boolean | undefined;
  let livePhoto: boolean | undefined;
  let removeLiveVideo = false;
  let newLiveVideoFile: File | null = null;

  if (contentType.includes("multipart/form-data")) {
    const formData = await readBoundedFormData(
      context.request,
      MOMENT_MAX_MULTIPART_BYTES,
    );
    if (formData === "too-large") {
      return jsonReply(
        { message: "Uploaded Live Photo video exceeds the 29 MB limit." },
        413,
      );
    }
    if (!formData) {
      return jsonReply({ message: "Invalid multipart update payload." }, 400);
    }
    id = readFormString(formData, "id", 64);
    if (formData.has("title")) title = readFormString(formData, "title", 160);
    if (formData.has("caption")) {
      caption = readFormString(formData, "caption", 1200);
    }
    if (formData.has("location")) {
      location = readFormString(formData, "location", 160);
    }
    if (formData.has("coordinates")) {
      coordinates = readFormString(formData, "coordinates", 120);
    }
    if (formData.has("altitude")) {
      const rawAlt = readFormString(formData, "altitude", 48);
      altitude = rawAlt ? formatAltitude(undefined, rawAlt) : "";
    }
    if (formData.has("device")) {
      device = readFormString(formData, "device", 120);
    }
    if (formData.has("lens")) lens = readFormString(formData, "lens", 160);
    if (formData.has("iso")) {
      const rawIso = readFormString(formData, "iso", 32);
      iso = rawIso ? formatIso(rawIso) : "";
    }
    if (formData.has("focalLength")) {
      const rawFl = readFormString(formData, "focalLength", 32);
      focalLength = rawFl ? formatFocalLength(rawFl) : "";
    }
    if (formData.has("ev")) {
      const rawEv = readFormString(formData, "ev", 32);
      ev = rawEv ? formatExposureBias(rawEv) : "";
    }
    if (formData.has("aperture")) {
      const rawAp = readFormString(formData, "aperture", 32);
      aperture = rawAp ? formatAperture(rawAp) : "";
    }
    if (formData.has("shutter")) {
      const rawSh = readFormString(formData, "shutter", 32);
      shutter = rawSh ? formatShutterSpeed(rawSh) : "";
    }
    if (formData.has("format")) {
      format = readFormString(formData, "format", 32);
    }
    if (formData.has("colorSpace")) {
      colorSpace = readFormString(formData, "colorSpace", 48);
    }
    if (formData.has("mode")) mode = readFormString(formData, "mode", 48);
    if (formData.has("album")) album = readFormString(formData, "album", 64);
    if (formData.has("aspect")) {
      const rawAspect = readFormString(formData, "aspect", 24);
      if (VALID_ASPECTS.has(rawAspect)) {
        aspect = rawAspect as StoredUploadedMomentEntry["aspect"];
      }
    }
    if (formData.has("takenAt")) {
      takenAtInput = readFormString(formData, "takenAt", 64);
    }
    featured = readOptionalFormBoolean(formData, "featured");
    hdr = readOptionalFormBoolean(formData, "hdr");
    raw = readOptionalFormBoolean(formData, "raw");
    livePhoto = readOptionalFormBoolean(formData, "livePhoto");
    removeLiveVideo = readFormBoolean(formData, "removeLiveVideo");
    const maybeVideo = formData.get("liveVideo");
    if (maybeVideo instanceof File && maybeVideo.size > 0) {
      newLiveVideoFile = maybeVideo;
    }
  } else {
    const rawBytes = await readBoundedBytes(context.request, 16_384);
    if (!rawBytes || rawBytes === "too-large") {
      return jsonReply({ message: "Invalid update payload." }, 400);
    }
    let body: Record<string, unknown>;
    try {
      const parsed = JSON.parse(rawBytes.toString("utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return jsonReply({ message: "Invalid JSON payload." }, 400);
      }
      body = parsed as Record<string, unknown>;
    } catch {
      return jsonReply({ message: "Malformed JSON payload." }, 400);
    }

    id = typeof body.id === "string" ? body.id.trim() : "";
    if (typeof body.title === "string") {
      title = body.title.trim().slice(0, 160);
    }
    if (typeof body.caption === "string") {
      caption = body.caption.trim().slice(0, 1200);
    }
    if (typeof body.location === "string") {
      location = body.location.trim().slice(0, 160);
    }
    if (typeof body.coordinates === "string") {
      coordinates = body.coordinates.trim().slice(0, 120);
    }
    if (typeof body.altitude === "string") {
      const rawAlt = body.altitude.trim().slice(0, 48);
      altitude = rawAlt ? formatAltitude(undefined, rawAlt) : "";
    }
    if (typeof body.device === "string") {
      device = body.device.trim().slice(0, 120);
    }
    if (typeof body.lens === "string") {
      lens = body.lens.trim().slice(0, 160);
    }
    if (typeof body.iso === "string") {
      const rawIso = body.iso.trim().slice(0, 32);
      iso = rawIso ? formatIso(rawIso) : "";
    }
    if (typeof body.focalLength === "string") {
      const rawFl = body.focalLength.trim().slice(0, 32);
      focalLength = rawFl ? formatFocalLength(rawFl) : "";
    }
    if (typeof body.ev === "string") {
      const rawEv = body.ev.trim().slice(0, 32);
      ev = rawEv ? formatExposureBias(rawEv) : "";
    }
    if (typeof body.aperture === "string") {
      const rawAp = body.aperture.trim().slice(0, 32);
      aperture = rawAp ? formatAperture(rawAp) : "";
    }
    if (typeof body.shutter === "string") {
      const rawSh = body.shutter.trim().slice(0, 32);
      shutter = rawSh ? formatShutterSpeed(rawSh) : "";
    }
    if (typeof body.format === "string") {
      format = body.format.trim().slice(0, 32);
    }
    if (typeof body.colorSpace === "string") {
      colorSpace = body.colorSpace.trim().slice(0, 48);
    }
    if (typeof body.mode === "string") {
      mode = body.mode.trim().slice(0, 48);
    }
    if (typeof body.album === "string") {
      album = body.album.trim().slice(0, 64);
    }
    if (typeof body.aspect === "string" && VALID_ASPECTS.has(body.aspect)) {
      aspect = body.aspect as StoredUploadedMomentEntry["aspect"];
    }
    if (typeof body.takenAt === "string") {
      takenAtInput = body.takenAt.trim().slice(0, 64);
    }
    if (typeof body.featured === "boolean") featured = body.featured;
    if (typeof body.hdr === "boolean") hdr = body.hdr;
    if (typeof body.raw === "boolean") raw = body.raw;
    if (typeof body.livePhoto === "boolean") livePhoto = body.livePhoto;
    if (typeof body.removeLiveVideo === "boolean") {
      removeLiveVideo = body.removeLiveVideo;
    }
  }

  if (!UPLOADED_ID_RE.test(id)) {
    return jsonReply(
      { message: "Only uploaded Moment photos can be edited here." },
      400,
    );
  }

  const existing = auth.store.getEntry(id);
  if (!existing) {
    return jsonReply({ message: "Photo entry not found." }, 404);
  }

  if (title !== undefined && !title) {
    return jsonReply({ message: "Photo title cannot be empty." }, 400);
  }

  let takenAtMs: number | undefined;
  let hasTime: boolean | undefined;
  if (takenAtInput !== undefined && takenAtInput !== "") {
    const resolved = resolveMomentDateInfo(
      { takenAt: takenAtInput },
      { createdAt: null, updatedAt: null },
    );
    if (!resolved.date) {
      return jsonReply(
        { message: "Invalid capture time format. Use YYYY-MM-DD HH:mm." },
        400,
      );
    }
    takenAtMs = resolved.date.getTime();
    hasTime = resolved.hasTime;
  }

  let liveVideoFilename: string | undefined;
  let newSavedFilename = "";
  try {
    if (newLiveVideoFile) {
      const videoBuf = Buffer.from(await newLiveVideoFile.arrayBuffer());
      const saved = saveMomentLiveVideo(
        videoBuf,
        auth.settings.mediaDir,
        id,
        newLiveVideoFile.name,
        newLiveVideoFile.type,
      );
      newSavedFilename = saved.filename;
      liveVideoFilename = saved.filename;
      livePhoto = true;
    } else if (removeLiveVideo) {
      liveVideoFilename = "";
      if (livePhoto === undefined) livePhoto = false;
    }

    const result = auth.store.updateEntry(id, {
      title,
      alt: title !== undefined ? title : undefined,
      caption,
      location,
      coordinates,
      altitude,
      device,
      lens,
      iso,
      focalLength,
      ev,
      aperture,
      shutter,
      format,
      colorSpace,
      hdr,
      raw,
      mode,
      album,
      aspect,
      takenAtMs,
      hasTime,
      featured,
      livePhoto,
      liveVideoFilename,
    });
    if (!result) {
      if (newSavedFilename) {
        deleteMomentSingleMediaFile(auth.settings.mediaDir, newSavedFilename);
      }
      return jsonReply({ message: "Photo entry not found." }, 404);
    }

    if (
      result.previous.liveVideoFilename &&
      result.previous.liveVideoFilename !== result.updated.liveVideoFilename
    ) {
      deleteMomentSingleMediaFile(
        auth.settings.mediaDir,
        result.previous.liveVideoFilename,
      );
    }

    return jsonReply({
      ok: true,
      id,
      takenAtMs: result.updated.takenAtMs,
      entry: serializeEditableEntry(result.updated),
    });
  } catch (error) {
    if (newSavedFilename && newSavedFilename !== existing.liveVideoFilename) {
      deleteMomentSingleMediaFile(auth.settings.mediaDir, newSavedFilename);
    }
    return jsonReply(
      {
        message:
          error instanceof Error ? error.message : "Failed to update photo.",
      },
      400,
    );
  }
};

export const DELETE: APIRoute = async (context) => {
  const auth = requireAuthenticatedMomentWrite(context);
  if (!auth.ok) return auth.response;

  const rawBytes = await readBoundedBytes(context.request, 4096);
  if (!rawBytes || rawBytes === "too-large") {
    return jsonReply({ message: "Invalid delete payload." }, 400);
  }

  let id = "";
  try {
    const parsed = JSON.parse(rawBytes.toString("utf8")) as { id?: unknown };
    if (typeof parsed?.id === "string") id = parsed.id.trim();
  } catch {
    return jsonReply({ message: "Malformed JSON payload." }, 400);
  }

  if (!UPLOADED_ID_RE.test(id)) {
    return jsonReply(
      { message: "Only mobile-uploaded photos can be deleted here." },
      400,
    );
  }

  const deleted = auth.store.deleteEntry(id);
  if (!deleted) {
    return jsonReply({ message: "Photo entry not found." }, 404);
  }

  deleteMomentMediaFiles(
    auth.settings.mediaDir,
    deleted.variants,
    deleted.liveVideoFilename,
  );
  return jsonReply({ ok: true, id });
};
