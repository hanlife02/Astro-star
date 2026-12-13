import type { APIRoute } from "astro";
import {
  jsonReply,
  readBoundedBytes,
  readBoundedFormData,
  requireAuthenticatedMomentWrite,
} from "../../../server/moment/http";
import {
  deleteMomentMediaFiles,
  processAndSaveMomentPhoto,
} from "../../../server/moment/media";
import { MOMENT_MAX_UPLOAD_BYTES } from "../../../server/moment/settings";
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
  formatShutterSpeed,
  resolveMomentDateInfo,
} from "../../../utils/moment";

export const prerender = false;

const VALID_ASPECTS = new Set([
  "auto",
  "landscape",
  "portrait",
  "square",
  "wide",
]);

function readFormString(form: FormData, key: string, maxLen = 500): string {
  const value = form.get(key);
  return typeof value === "string" ? value.trim().slice(0, maxLen) : "";
}

function readFormBoolean(form: FormData, key: string): boolean {
  const value = form.get(key);
  return value === "true" || value === "1" || value === "on";
}

export const POST: APIRoute = async (context) => {
  const auth = requireAuthenticatedMomentWrite(context);
  if (!auth.ok) return auth.response;

  const formData = await readBoundedFormData(
    context.request,
    MOMENT_MAX_UPLOAD_BYTES + 524_288,
  );
  if (formData === "too-large") {
    return jsonReply(
      { message: "Uploaded photo exceeds the 25 MB limit." },
      413,
    );
  }
  if (!formData) {
    return jsonReply({ message: "Invalid multipart form upload." }, 400);
  }

  const photo = formData.get("photo");
  if (!(photo instanceof File)) {
    return jsonReply({ message: "Missing photo file." }, 400);
  }

  const title = readFormString(formData, "title", 160);
  if (!title) {
    return jsonReply({ message: "Photo title is required." }, 400);
  }

  try {
    const buffer = Buffer.from(await photo.arrayBuffer());
    const { entryId, inspected, variants } = await processAndSaveMomentPhoto(
      buffer,
      auth.settings.mediaDir,
      photo.name,
    );

    const exif = inspected.exif;
    const nowDate = new Date();
    const takenAtInput = readFormString(formData, "takenAt", 64);
    const { date, hasTime } = resolveMomentDateInfo(
      { takenAt: takenAtInput || undefined },
      { createdAt: nowDate, updatedAt: nowDate },
      exif,
    );
    const resolvedDate = date ?? nowDate;
    const resolvedHasTime =
      takenAtInput || exif.dateTimeOriginal ? hasTime : true;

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
      livePhoto: readFormBoolean(formData, "livePhoto"),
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

    return jsonReply({ ok: true, id: entryId }, 201);
  } catch (error) {
    return jsonReply(
      {
        message:
          error instanceof Error ? error.message : "Failed to save photo.",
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

  if (!/^up-[0-9a-f-]{36}$/.test(id)) {
    return jsonReply(
      { message: "Only mobile-uploaded photos can be deleted here." },
      400,
    );
  }

  const deleted = auth.store.deleteEntry(id);
  if (!deleted) {
    return jsonReply({ message: "Photo entry not found." }, 404);
  }

  deleteMomentMediaFiles(auth.settings.mediaDir, deleted.variants);
  return jsonReply({ ok: true, id });
};
