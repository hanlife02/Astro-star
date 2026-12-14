import { createReadStream, existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { APIRoute } from "astro";
import {
  getMomentMediaContentType,
  SAFE_MOMENT_MEDIA_FILENAME_RE,
} from "../../../../server/moment/media";
import { getMomentSettings } from "../../../../server/moment/settings";

export const prerender = false;

function parseByteRange(
  rangeHeader: string,
  totalSize: number,
): { start: number; end: number } | "invalid" | null {
  const trimmed = rangeHeader.trim();
  if (!trimmed.toLowerCase().startsWith("bytes=")) return null;
  const spec = trimmed.slice(6).trim();
  if (!spec || spec.includes(",")) return "invalid";

  const match = spec.match(/^(\d*)-(\d*)$/);
  if (!match) return "invalid";

  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return "invalid";

  if (!rawStart) {
    const suffixLength = Number.parseInt(rawEnd, 10);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) return "invalid";
    const start = Math.max(0, totalSize - suffixLength);
    return { start, end: totalSize - 1 };
  }

  const start = Number.parseInt(rawStart, 10);
  const end = rawEnd
    ? Math.min(totalSize - 1, Number.parseInt(rawEnd, 10))
    : totalSize - 1;

  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    start >= totalSize ||
    end < start
  ) {
    return "invalid";
  }

  return { start, end };
}

function serveMediaRequest(
  filename: string,
  request: Request,
  headOnly: boolean,
): Response {
  if (!SAFE_MOMENT_MEDIA_FILENAME_RE.test(filename)) {
    return new Response(null, { status: 404 });
  }

  const { mediaDir } = getMomentSettings();
  const filePath = join(mediaDir, filename);
  if (!existsSync(filePath)) {
    return new Response(null, { status: 404 });
  }

  const totalSize = statSync(filePath).size;
  const contentType = getMomentMediaContentType(filename);
  const etag = `"${filename}"`;
  const rangeHeader = request.headers.get("range");

  const baseHeaders: Record<string, string> = {
    "Content-Type": contentType,
    "Accept-Ranges": "bytes",
    "Cache-Control": "public, max-age=31536000, immutable",
    ETag: etag,
    "X-Content-Type-Options": "nosniff",
  };

  if (!rangeHeader && request.headers.get("if-none-match") === etag) {
    return new Response(null, {
      status: 304,
      headers: {
        ETag: etag,
        "Cache-Control": "public, max-age=31536000, immutable",
      },
    });
  }

  if (headOnly) {
    return new Response(null, {
      status: 200,
      headers: {
        ...baseHeaders,
        "Content-Length": String(totalSize),
      },
    });
  }

  if (rangeHeader) {
    const parsed = parseByteRange(rangeHeader, totalSize);
    if (parsed === "invalid") {
      return new Response(null, {
        status: 416,
        headers: {
          "Content-Range": `bytes */${totalSize}`,
          "Accept-Ranges": "bytes",
        },
      });
    }
    if (parsed) {
      const chunkLength = parsed.end - parsed.start + 1;
      const stream = Readable.toWeb(
        createReadStream(filePath, { start: parsed.start, end: parsed.end }),
      ) as ReadableStream;
      return new Response(stream, {
        status: 206,
        headers: {
          ...baseHeaders,
          "Content-Range": `bytes ${parsed.start}-${parsed.end}/${totalSize}`,
          "Content-Length": String(chunkLength),
        },
      });
    }
  }

  const stream = Readable.toWeb(createReadStream(filePath)) as ReadableStream;
  return new Response(stream, {
    status: 200,
    headers: {
      ...baseHeaders,
      "Content-Length": String(totalSize),
    },
  });
}

export const GET: APIRoute = ({ params, request }) =>
  serveMediaRequest(params.file ?? "", request, false);

export const HEAD: APIRoute = ({ params, request }) =>
  serveMediaRequest(params.file ?? "", request, true);
