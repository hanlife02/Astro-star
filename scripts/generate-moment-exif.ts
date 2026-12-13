import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  inspectLocalMomentImage,
  type LocalMomentImageMetadata,
} from "../src/utils/moment-exif.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MOMENT_CONTENT_DIR = join(ROOT, "src", "content", "moment");
const OUT_DIR = join(ROOT, "src", "gitlog");
const OUT_FILE = join(OUT_DIR, "moment-exif.json");

function collectMomentFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];

  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectMomentFiles(full));
    } else if (/\.(md|mdx)$/i.test(entry.name)) {
      results.push(full);
    }
  }
  return results.sort();
}

export async function collectMomentExifManifest(
  rootDir: string = ROOT,
  momentDir: string = MOMENT_CONTENT_DIR,
): Promise<Record<string, LocalMomentImageMetadata>> {
  const files = collectMomentFiles(momentDir);
  const manifest: Record<string, LocalMomentImageMetadata> = {};

  for (const file of files) {
    const key = relative(rootDir, file).replace(/\\/g, "/");
    manifest[key] = await inspectLocalMomentImage(key, undefined, rootDir);
  }

  return manifest;
}

export async function main() {
  const manifest = await collectMomentExifManifest(ROOT, MOMENT_CONTENT_DIR);
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(OUT_FILE, JSON.stringify(manifest, null, 2), "utf8");
  console.log(
    `Generated ${OUT_FILE} with ${Object.keys(manifest).length} moment entries.`,
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  await main();
}
