import type { APIRoute } from "astro";
import {
  jsonReply,
  readBoundedFormData,
  requireAuthenticatedMomentWrite,
} from "../../../server/moment/http";
import { inspectUploadedPhotoBuffer } from "../../../server/moment/media";
import { MOMENT_MAX_UPLOAD_BYTES } from "../../../server/moment/settings";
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
  formatShutterSpeed,
  parseExifDateTime,
} from "../../../utils/moment";

export const prerender = false;

const localInputFormatter = new Intl.DateTimeFormat("en-CA", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: CONTENT_TIME_ZONE,
});

function formatDateForInput(date: Date): string {
  const parts = Object.fromEntries(
    localInputFormatter
      .formatToParts(date)
      .filter((p) => p.type !== "literal")
      .map((p) => [p.type, p.value]),
  ) as Record<"year" | "month" | "day" | "hour" | "minute", string>;
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

export const POST: APIRoute = async (context) => {
  const auth = requireAuthenticatedMomentWrite(context);
  if (!auth.ok) return auth.response;

  const formData = await readBoundedFormData(
    context.request,
    MOMENT_MAX_UPLOAD_BYTES + 262_144,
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

  try {
    const buffer = Buffer.from(await photo.arrayBuffer());
    const meta = await inspectUploadedPhotoBuffer(buffer, photo.name);
    const exif = meta.exif;
    const exifDate = parseExifDateTime(
      exif.dateTimeOriginal,
      exif.offsetTimeOriginal,
    );

    const stemTitle = photo.name
      .replace(/\.[^.]+$/, "")
      .replace(/[_-]+/g, " ")
      .trim();

    return jsonReply({
      suggestedTitle: stemTitle || "Moment",
      takenAt: exifDate ? formatDateForInput(exifDate) : "",
      device: formatCameraModel(exif.make, exif.model),
      lens: exif.lensModel ?? "",
      iso: formatIso(exif.iso),
      focalLength: formatFocalLength(
        exif.focalLengthIn35mm ?? exif.focalLength,
      ),
      ev: formatExposureBias(exif.exposureBias),
      aperture: formatAperture(exif.fNumber),
      shutter: formatShutterSpeed(exif.exposureTime),
      dimensions: formatDimensions(meta.width, meta.height),
      megapixels: formatMegapixels(meta.width, meta.height),
      format: meta.format ?? "",
      fileSize: formatFileSize(meta.fileSizeBytes),
      colorSpace: meta.colorSpace ?? "",
      hasGps: exif.latitude !== undefined && exif.longitude !== undefined,
      coordinates: formatGpsCoordinates(exif.latitude, exif.longitude),
      latitude: exif.latitude ?? null,
      longitude: exif.longitude ?? null,
      altitude: formatAltitude(exif.altitude),
    });
  } catch (error) {
    return jsonReply(
      {
        message:
          error instanceof Error ? error.message : "Failed to inspect photo.",
      },
      400,
    );
  }
};
