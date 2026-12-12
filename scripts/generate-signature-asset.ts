import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { site } from "../src/config/site.ts";
import {
  SIGNATURE_ASSET_BASENAME,
  isValidSignatureSvgMarkup,
  normalizeSignatureSvgMarkup,
} from "../src/utils/signature-svg.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT_FILE = join(ROOT, "public", SIGNATURE_ASSET_BASENAME);

export interface SyncSignatureAssetResult {
  status: "generated" | "up-to-date" | "empty" | "invalid";
  removed: boolean;
  message: string;
}

export function syncSignatureAsset(
  rawSvg: string,
  outFile: string = OUT_FILE,
): SyncSignatureAssetResult {
  const normalized = normalizeSignatureSvgMarkup(rawSvg ?? "");

  if (!rawSvg.trim() || !normalized) {
    const hadExisting = existsSync(outFile);
    rmSync(outFile, { force: true });
    const message = hadExisting
      ? `Removed stale signature asset because signatureSvg is empty: ${outFile}`
      : "Skipped signature asset generation: signatureSvg is empty.";
    console.log(message);
    return { status: "empty", removed: hadExisting, message };
  }

  if (!isValidSignatureSvgMarkup(normalized)) {
    const hadExisting = existsSync(outFile);
    rmSync(outFile, { force: true });
    const message =
      "Skipped signature asset generation: signatureSvg is not valid <svg> markup.";
    console.warn(message);
    return { status: "invalid", removed: hadExisting, message };
  }

  const output = `${normalized}\n`;
  mkdirSync(dirname(outFile), { recursive: true });

  if (existsSync(outFile) && readFileSync(outFile, "utf8") === output) {
    const message = `Signature asset is up to date: ${outFile}`;
    console.log(message);
    return { status: "up-to-date", removed: false, message };
  }

  writeFileSync(outFile, output, "utf8");
  const message = `Generated signature asset: ${outFile}`;
  console.log(message);
  return { status: "generated", removed: false, message };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const profile = site.profile as { signatureSvg?: string };
  syncSignatureAsset(profile.signatureSvg ?? "", OUT_FILE);
}
