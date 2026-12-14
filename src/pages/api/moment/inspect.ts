import type { APIRoute } from "astro";
import {
  jsonReply,
  readBoundedFormData,
  requireAuthenticatedMomentWrite,
} from "../../../server/moment/http";
import {
  extractEmbeddedMotionPhotoVideo,
  inspectLiveVideoBuffer,
  inspectUploadedPhotoBuffer,
} from "../../../server/moment/media";
import { MOMENT_MAX_MULTIPART_BYTES } from "../../../server/moment/settings";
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
  second: "2-digit",
  hourCycle: "h23",
  timeZone: CONTENT_TIME_ZONE,
});

function formatDateForInput(date: Date): string {
  const parts = Object.fromEntries(
    localInputFormatter
      .formatToParts(date)
      .filter((p) => p.type !== "literal")
      .map((p) => [p.type, p.value]),
  ) as Record<"year" | "month" | "day" | "hour" | "minute" | "second", string>;
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
}

export const POST: APIRoute = async (context) => {
  const auth = requireAuthenticatedMomentWrite(context);
  if (!auth.ok) return auth.response;

  const formData = await readBoundedFormData(
    context.request,
    MOMENT_MAX_MULTIPART_BYTES,
  );
  if (formData === "too-large") {
    return jsonReply(
      { message: "Uploaded media exceeds the 29 MB limit." },
      413,
    );
  }
  if (!formData) {
    return jsonReply({ message: "Invalid multipart form upload." }, 400);
  }

  const photo = formData.get("photo");
  const liveVideo = formData.get("liveVideo");
  if (!(photo instanceof File) && !(liveVideo instanceof File)) {
    return jsonReply({ message: "Missing photo or video file." }, 400);
  }

  try {
    let videoDate: Date | null = null;
    if (liveVideo instanceof File && liveVideo.size > 0) {
      const videoBuf = Buffer.from(await liveVideo.arrayBuffer());
      videoDate = inspectLiveVideoBuffer(
        videoBuf,
        liveVideo.name,
        liveVideo.type,
      ).creationDate;
    }

    if (!(photo instanceof File)) {
      const videoName =
        liveVideo instanceof File ? liveVideo.name : "Live Moment";
      const stemTitle = videoName
        .replace(/\.[^.]+$/, "")
        .replace(/[_-]+/g, " ")
        .trim();
      return jsonReply({
        suggestedTitle: stemTitle || "Moment",
        takenAt: videoDate ? formatDateForInput(videoDate) : "",
        device: "",
        lens: "",
        iso: "",
        focalLength: "",
        ev: "",
        aperture: "",
        shutter: "",
        dimensions: "",
        megapixels: "",
        format: "MOV",
        fileSize:
          liveVideo instanceof File ? formatFileSize(liveVideo.size) : "",
        colorSpace: "",
        hasGps: false,
        coordinates: "",
        latitude: null,
        longitude: null,
        altitude: "",
      });
    }

    const buffer = Buffer.from(await photo.arrayBuffer());
    const meta = await inspectUploadedPhotoBuffer(buffer, photo.name);
    const embeddedVideo = extractEmbeddedMotionPhotoVideo(buffer);
    if (!videoDate && embeddedVideo) {
      try {
        videoDate = inspectLiveVideoBuffer(
          embeddedVideo,
          "motion.mp4",
          "video/mp4",
        ).creationDate;
      } catch {}
    }
    const exif = meta.exif;
    const resolvedCaptureDate =
      parseExifDateTime(exif.dateTimeOriginal, exif.offsetTimeOriginal) ??
      videoDate;

    const stemTitle = photo.name
      .replace(/\.[^.]+$/, "")
      .replace(/[_-]+/g, " ")
      .trim();

    return jsonReply({
      suggestedTitle: stemTitle || "Moment",
      takenAt: resolvedCaptureDate
        ? formatDateForInput(resolvedCaptureDate)
        : "",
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
      hasEmbeddedLiveVideo: Boolean(embeddedVideo),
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
