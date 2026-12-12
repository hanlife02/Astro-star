import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_LARGE_ASSET_LIMIT_BYTES = Number(
  process.env.ASSET_AUDIT_LIMIT_BYTES ?? 800 * 1024,
);
// Content images are committed originals; Astro compresses them at build time,
// so the ceiling only guards repository weight, not what visitors download.
const DEFAULT_CONTENT_IMAGE_LIMIT_BYTES = Number(
  process.env.CONTENT_IMAGE_AUDIT_LIMIT_BYTES ?? 2 * 1024 * 1024,
);
const DEFAULT_REPORT_LIMIT = Number(process.env.ASSET_AUDIT_REPORT_LIMIT ?? 30);
export const IMAGE_EXTENSIONS = new Set([
  ".avif",
  ".gif",
  ".jpeg",
  ".jpg",
  ".png",
  ".webp",
]);

export type Asset = {
  path: string;
  size: number;
};

export type MissingFigureReference = {
  path: string;
  sources: string[];
};

export interface AssetAuditOptions {
  rootDir?: string;
  largeAssetLimitBytes?: number;
  contentImageLimitBytes?: number;
}

export interface AssetAuditResult {
  assets: Asset[];
  largeAssets: Asset[];
  unreferencedAssets: Asset[];
  missingFigureReferences: MissingFigureReference[];
  contentImages: Asset[];
  oversizedContentImages: Asset[];
  hasViolations: boolean;
}

function walk(dir: string, predicate: (path: string) => boolean) {
  const files: string[] = [];
  if (!existsSync(dir)) return files;

  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);

    if (entry.isDirectory()) {
      files.push(...walk(fullPath, predicate));
    } else if (predicate(fullPath)) {
      files.push(fullPath);
    }
  }

  return files;
}

export function formatBytes(bytes: number) {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

function getExtension(path: string) {
  const match = basename(path).match(/\.[^.]+$/);
  return match?.[0].toLowerCase() ?? "";
}

function collectFigureAssets(rootDir: string, publicFiguresDir: string) {
  if (!existsSync(publicFiguresDir)) {
    return [];
  }

  return walk(publicFiguresDir, (path) =>
    IMAGE_EXTENSIONS.has(getExtension(path)),
  )
    .map((path): Asset => {
      const relativePath = relative(rootDir, path).replace(/\\/g, "/");
      return {
        path: relativePath,
        size: statSync(path).size,
      };
    })
    .sort((a, b) => b.size - a.size);
}

function collectContentImageAssets(rootDir: string, contentDir: string) {
  if (!existsSync(contentDir)) {
    return [];
  }

  return walk(contentDir, (path) => IMAGE_EXTENSIONS.has(getExtension(path)))
    .map(
      (path): Asset => ({
        path: relative(rootDir, path).replace(/\\/g, "/"),
        size: statSync(path).size,
      }),
    )
    .sort((a, b) => b.size - a.size);
}

function prepareSourceForFigureScan(source: string, filePath?: string): string {
  if (!filePath || !/\.(md|mdx)$/i.test(filePath)) {
    return source;
  }

  const normalized = source.replace(/^\uFEFF/, "");
  const frontmatterMatch = normalized.match(
    /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/,
  );
  const frontmatterText = frontmatterMatch
    ? (frontmatterMatch[1] ?? "").replace(/^[ \t]*#.*$/gm, "")
    : "";
  let body = frontmatterMatch
    ? normalized.slice(frontmatterMatch[0].length)
    : normalized;

  body = body.replace(
    /^[ \t]{0,3}(`{3,}|~{3,})[^\r\n]*\r?\n[\s\S]*?\r?\n[ \t]{0,3}\1[ \t]*(?=\r?\n|$)/gm,
    "",
  );
  body = body
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "");
  body = body.replace(/(`+)(?!`)(?:(?!\r?\n[ \t]*\r?\n)[\s\S])*?\1/g, "");

  return `${frontmatterText}\n${body}`;
}

export function extractFigureReferencesFromSource(
  source: string,
  filePath?: string,
): string[] {
  const scannable = prepareSourceForFigureScan(source, filePath);
  const referenced = new Set<string>();
  const pattern = /(?<![A-Za-z0-9._~:/-])\/figures\/[^"'()\]\s<>`${}]+/g;

  for (const match of scannable.matchAll(pattern)) {
    const endIndex = (match.index ?? 0) + match[0].length;
    if (scannable.slice(endIndex, endIndex + 2) === "${") {
      continue;
    }

    const rawPathname = match[0].split(/[?#]/, 1)[0];
    if (!rawPathname.slice("/figures/".length)) {
      continue;
    }

    try {
      const pathname = decodeURIComponent(rawPathname);
      referenced.add(`public${pathname}`);
    } catch {
      referenced.add(`public${rawPathname}`);
    }
  }

  return [...referenced];
}

function figureAssetExists(
  publicFiguresDir: string,
  assetPath: string,
): boolean {
  const prefix = "public/figures/";
  if (!assetPath.startsWith(prefix)) return false;

  const relativeFigurePath = assetPath.slice(prefix.length);
  if (!relativeFigurePath) return false;

  const resolvedFiguresRoot = resolve(publicFiguresDir);
  const resolvedCandidate = resolve(resolvedFiguresRoot, relativeFigurePath);
  const rel = relative(resolvedFiguresRoot, resolvedCandidate);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
    return false;
  }

  return existsSync(resolvedCandidate) && statSync(resolvedCandidate).isFile();
}

function collectFigureReferences(rootDir: string, publicFiguresDir: string) {
  const referenced = new Set<string>();
  const srcReferences = new Map<string, Set<string>>();
  const srcDir = join(rootDir, "src");
  const publicDir = join(rootDir, "public");
  const isScannableTextFile = (path: string) => {
    if (path.startsWith(publicFiguresDir)) return false;
    return /\.(astro|css|html|js|json|md|mdx|mjs|ts|tsx)$/i.test(path);
  };

  for (const filePath of walk(srcDir, isScannableTextFile)) {
    const content = readFileSync(filePath, "utf8");
    const relSource = relative(rootDir, filePath).replace(/\\/g, "/");

    for (const assetPath of extractFigureReferencesFromSource(
      content,
      filePath,
    )) {
      referenced.add(assetPath);
      const sources = srcReferences.get(assetPath) ?? new Set<string>();
      sources.add(relSource);
      srcReferences.set(assetPath, sources);
    }
  }

  for (const filePath of walk(publicDir, isScannableTextFile)) {
    const content = readFileSync(filePath, "utf8");
    for (const assetPath of extractFigureReferencesFromSource(
      content,
      filePath,
    )) {
      referenced.add(assetPath);
    }
  }

  const missingFigureReferences: MissingFigureReference[] = [];
  for (const [assetPath, sources] of srcReferences.entries()) {
    if (!figureAssetExists(publicFiguresDir, assetPath)) {
      missingFigureReferences.push({
        path: assetPath,
        sources: [...sources].sort(),
      });
    }
  }
  missingFigureReferences.sort((a, b) => a.path.localeCompare(b.path));

  return { referenced, missingFigureReferences };
}

export function auditAssets(options?: AssetAuditOptions): AssetAuditResult {
  const rootDir = options?.rootDir ?? ROOT;
  const publicFiguresDir = join(rootDir, "public", "figures");
  const contentDir = join(rootDir, "src", "content");
  const largeAssetLimitBytes =
    options?.largeAssetLimitBytes ?? DEFAULT_LARGE_ASSET_LIMIT_BYTES;
  const contentImageLimitBytes =
    options?.contentImageLimitBytes ?? DEFAULT_CONTENT_IMAGE_LIMIT_BYTES;

  const assets = collectFigureAssets(rootDir, publicFiguresDir);
  const { referenced, missingFigureReferences } = collectFigureReferences(
    rootDir,
    publicFiguresDir,
  );
  const largeAssets = assets.filter(
    (asset) => asset.size > largeAssetLimitBytes,
  );
  const unreferencedAssets = assets.filter(
    (asset) => !referenced.has(asset.path),
  );
  const contentImages = collectContentImageAssets(rootDir, contentDir);
  const oversizedContentImages = contentImages.filter(
    (asset) => asset.size > contentImageLimitBytes,
  );
  const hasViolations =
    largeAssets.length > 0 ||
    oversizedContentImages.length > 0 ||
    missingFigureReferences.length > 0;

  return {
    assets,
    largeAssets,
    unreferencedAssets,
    missingFigureReferences,
    contentImages,
    oversizedContentImages,
    hasViolations,
  };
}

export function main(
  options?: AssetAuditOptions & {
    reportLimit?: number;
    log?: (message: string) => void;
  },
) {
  const largeAssetLimitBytes =
    options?.largeAssetLimitBytes ?? DEFAULT_LARGE_ASSET_LIMIT_BYTES;
  const contentImageLimitBytes =
    options?.contentImageLimitBytes ?? DEFAULT_CONTENT_IMAGE_LIMIT_BYTES;
  const reportLimit = options?.reportLimit ?? DEFAULT_REPORT_LIMIT;
  const log = options?.log ?? console.log;

  const result = auditAssets({
    ...options,
    largeAssetLimitBytes,
    contentImageLimitBytes,
  });
  const {
    assets,
    largeAssets,
    unreferencedAssets,
    missingFigureReferences,
    contentImages,
    oversizedContentImages,
  } = result;

  const totalSize = assets.reduce((sum, asset) => sum + asset.size, 0);

  log(
    `Asset audit: ${assets.length} figure images, ${formatBytes(totalSize)} total.`,
  );
  log(
    `Large image threshold: ${formatBytes(largeAssetLimitBytes)}. Found ${largeAssets.length}.`,
  );

  largeAssets.slice(0, reportLimit).forEach((asset) => {
    log(`large ${formatBytes(asset.size).padStart(8)}  ${asset.path}`);
  });

  if (largeAssets.length > reportLimit) {
    log(`... ${largeAssets.length - reportLimit} more large images.`);
  }

  log(`Unreferenced figure images: ${unreferencedAssets.length}.`);
  unreferencedAssets.slice(0, reportLimit).forEach((asset) => {
    log(`unused ${formatBytes(asset.size).padStart(7)}  ${asset.path}`);
  });

  if (unreferencedAssets.length > reportLimit) {
    log(
      `... ${unreferencedAssets.length - reportLimit} more unreferenced images.`,
    );
  }

  log(`Missing figure references: ${missingFigureReferences.length}.`);
  missingFigureReferences.slice(0, reportLimit).forEach((item) => {
    log(`missing ${item.path} (referenced in ${item.sources.join(", ")})`);
  });

  if (missingFigureReferences.length > reportLimit) {
    log(
      `... ${missingFigureReferences.length - reportLimit} more missing figure references.`,
    );
  }

  const contentTotalSize = contentImages.reduce(
    (sum, asset) => sum + asset.size,
    0,
  );

  log(
    `Content originals: ${contentImages.length} images, ${formatBytes(contentTotalSize)} total.`,
  );
  log(
    `Content original threshold: ${formatBytes(contentImageLimitBytes)}. Found ${oversizedContentImages.length}.`,
  );

  oversizedContentImages.slice(0, reportLimit).forEach((asset) => {
    log(`oversize ${formatBytes(asset.size).padStart(5)}  ${asset.path}`);
  });

  if (oversizedContentImages.length > reportLimit) {
    log(
      `... ${oversizedContentImages.length - reportLimit} more oversized content originals.`,
    );
  }

  if (result.hasViolations) {
    process.exitCode = 1;
  }

  return result;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
