import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { APIRoute } from "astro";
import { SAFE_MOMENT_MEDIA_FILENAME_RE } from "../../../../server/moment/media";
import { getMomentSettings } from "../../../../server/moment/settings";

export const prerender = false;

export const GET: APIRoute = ({ params, request }) => {
  const filename = params.file ?? "";
  if (!SAFE_MOMENT_MEDIA_FILENAME_RE.test(filename)) {
    return new Response(null, { status: 404 });
  }

  const etag = `"${filename}"`;
  if (request.headers.get("if-none-match") === etag) {
    return new Response(null, {
      status: 304,
      headers: {
        ETag: etag,
        "Cache-Control": "public, max-age=31536000, immutable",
      },
    });
  }

  const { mediaDir } = getMomentSettings();
  const filePath = join(mediaDir, filename);
  if (!existsSync(filePath)) {
    return new Response(null, { status: 404 });
  }

  const bytes = readFileSync(filePath);
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: {
      "Content-Type": "image/webp",
      "Content-Length": String(bytes.byteLength),
      "Cache-Control": "public, max-age=31536000, immutable",
      ETag: etag,
      "X-Content-Type-Options": "nosniff",
    },
  });
};
