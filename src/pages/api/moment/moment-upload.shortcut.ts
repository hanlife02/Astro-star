import type { APIRoute } from "astro";
import {
  getMomentShortcutBytes,
  MOMENT_SHORTCUT_FILENAME,
} from "../../../server/moment/shortcut-binary";

export const prerender = false;

function buildShortcutResponse(headOnly: boolean): Response {
  const bytes = getMomentShortcutBytes();
  const headers: Record<string, string> = {
    "Content-Type": "application/x-shortcuts",
    "Content-Disposition": `attachment; filename="${MOMENT_SHORTCUT_FILENAME}"`,
    "Content-Length": String(bytes.byteLength),
    "Cache-Control": "public, max-age=60, must-revalidate",
    "X-Content-Type-Options": "nosniff",
  };
  return new Response(headOnly ? null : new Uint8Array(bytes), {
    status: 200,
    headers,
  });
}

export const GET: APIRoute = () => buildShortcutResponse(false);
export const HEAD: APIRoute = () => buildShortcutResponse(true);
