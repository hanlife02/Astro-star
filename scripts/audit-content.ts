import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse as parseYaml } from "yaml";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CONTENT_DIR = join(ROOT, "src", "content");

export const CONTENT_SECTIONS = [
  "blog",
  "note",
  "project",
  "moment",
  "page",
] as const;
export const REQUIRED_FIELDS_BY_SECTION = {
  blog: ["title", "description"],
  note: ["title"],
  project: ["routeSlug", "title", "description"],
  moment: ["title", "image"],
  page: ["title"],
} as const;
export const VALID_PAGE_BACKGROUNDS = new Set([
  "home",
  "code-rain",
  "constellation",
  "content",
  "moment",
]);
export const VALID_MOMENT_ASPECTS = new Set([
  "auto",
  "landscape",
  "portrait",
  "square",
  "wide",
]);

export type Section = (typeof CONTENT_SECTIONS)[number];

export interface ContentAuditFinding {
  file: string;
  issues: string[];
}

function walk(dir: string) {
  const files: string[] = [];
  if (!existsSync(dir)) return files;

  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);

    if (entry.isDirectory()) {
      files.push(...walk(fullPath));
    } else if (/\.(md|mdx)$/i.test(entry.name)) {
      files.push(fullPath);
    }
  }

  return files;
}

export function parseFrontmatter(source: string): Record<string, unknown> {
  const normalized = source.replace(/^\uFEFF/, "");
  const match = normalized.match(
    /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/,
  );

  if (!match) {
    return {};
  }

  const parsed = parseYaml(match[1] ?? "");
  if (parsed === null || parsed === undefined) {
    return {};
  }

  if (typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new TypeError("Frontmatter must be a YAML mapping.");
  }

  return parsed as Record<string, unknown>;
}

function hasRequiredFieldValue(field: string, value: unknown): boolean {
  if (field === "routeSlug" && typeof value === "number") {
    return Number.isFinite(value);
  }

  return typeof value === "string" && value.trim().length > 0;
}

export function isValidDate(value: unknown): boolean {
  if (value instanceof Date) {
    return !Number.isNaN(value.getTime());
  }

  if (typeof value !== "string") {
    return false;
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return false;
  }

  const ymdMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})(?:$|[T\s])/);
  if (ymdMatch) {
    const year = Number(ymdMatch[1]);
    const month = Number(ymdMatch[2]);
    const day = Number(ymdMatch[3]);
    const utcCheck = new Date(Date.UTC(year, month - 1, day));
    if (
      utcCheck.getUTCFullYear() !== year ||
      utcCheck.getUTCMonth() !== month - 1 ||
      utcCheck.getUTCDate() !== day
    ) {
      return false;
    }
  }

  return !Number.isNaN(new Date(trimmed).getTime());
}

function isValidMomentImage(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return false;

  if (trimmed.startsWith("/")) {
    return !trimmed.startsWith("//") && !trimmed.startsWith("/\\");
  }

  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(trimmed)) {
    if (!/^https?:\/\//i.test(trimmed)) return false;
    try {
      const parsed = new URL(trimmed);
      return (
        (parsed.protocol === "http:" || parsed.protocol === "https:") &&
        Boolean(parsed.hostname)
      );
    } catch {
      return false;
    }
  }

  return true;
}

export function auditContentSource(section: Section, source: string): string[] {
  let frontmatter: Record<string, unknown>;
  try {
    frontmatter = parseFrontmatter(source);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return [`invalid frontmatter: ${reason}`];
  }

  const issues: string[] = [];
  const isDraft = section !== "page" && frontmatter.published === false;

  if (!isDraft) {
    for (const field of REQUIRED_FIELDS_BY_SECTION[section]) {
      if (!hasRequiredFieldValue(field, frontmatter[field])) {
        issues.push(`missing ${field}`);
      }
    }
  }

  if (
    section === "page" &&
    frontmatter.background !== undefined &&
    frontmatter.background !== null
  ) {
    if (
      typeof frontmatter.background !== "string" ||
      !VALID_PAGE_BACKGROUNDS.has(frontmatter.background)
    ) {
      issues.push(`invalid background: ${String(frontmatter.background)}`);
    }
  }

  if (section === "moment") {
    if (
      frontmatter.image !== undefined &&
      frontmatter.image !== null &&
      !(typeof frontmatter.image === "string" && !frontmatter.image.trim()) &&
      !isValidMomentImage(frontmatter.image)
    ) {
      issues.push(`invalid image: ${String(frontmatter.image)}`);
    }

    if (
      frontmatter.aspect !== undefined &&
      frontmatter.aspect !== null &&
      (typeof frontmatter.aspect !== "string" ||
        !VALID_MOMENT_ASPECTS.has(frontmatter.aspect))
    ) {
      issues.push(`invalid aspect: ${String(frontmatter.aspect)}`);
    }

    if (
      frontmatter.latitude !== undefined &&
      frontmatter.latitude !== null &&
      (typeof frontmatter.latitude !== "number" ||
        !Number.isFinite(frontmatter.latitude) ||
        frontmatter.latitude < -90 ||
        frontmatter.latitude > 90)
    ) {
      issues.push(`invalid latitude: ${String(frontmatter.latitude)}`);
    }

    if (
      frontmatter.longitude !== undefined &&
      frontmatter.longitude !== null &&
      (typeof frontmatter.longitude !== "number" ||
        !Number.isFinite(frontmatter.longitude) ||
        frontmatter.longitude < -180 ||
        frontmatter.longitude > 180)
    ) {
      issues.push(`invalid longitude: ${String(frontmatter.longitude)}`);
    }
  }

  const dateFields =
    section === "moment"
      ? (["takenAt", "createdAt", "updatedAt"] as const)
      : (["createdAt", "updatedAt"] as const);
  for (const field of dateFields) {
    const value = frontmatter[field];
    if (value !== undefined && value !== null && !isValidDate(value)) {
      issues.push(`invalid ${field}: ${String(value)}`);
    }
  }

  return issues;
}

export function auditFile(section: Section, filePath: string): string[] {
  const source = readFileSync(filePath, "utf8");
  return auditContentSource(section, source);
}

export function auditContentDirectory(
  contentDir = CONTENT_DIR,
  rootDir = ROOT,
): ContentAuditFinding[] {
  const findings: ContentAuditFinding[] = [];

  for (const section of CONTENT_SECTIONS) {
    const sectionDir = join(contentDir, section);
    if (!existsSync(sectionDir)) continue;

    for (const filePath of walk(sectionDir)) {
      const issues = auditFile(section, filePath);
      if (issues.length === 0) continue;

      findings.push({
        file: relative(rootDir, filePath).replace(/\\/g, "/"),
        issues,
      });
    }
  }

  return findings;
}

export function main(options?: {
  contentDir?: string;
  rootDir?: string;
  log?: (message: string) => void;
}) {
  const rootDir = options?.rootDir ?? ROOT;
  const contentDir = options?.contentDir ?? join(rootDir, "src", "content");
  const log = options?.log ?? console.log;
  const findings = auditContentDirectory(contentDir, rootDir);

  if (findings.length === 0) {
    log("Content audit: no metadata issues found.");
    return findings;
  }

  process.exitCode = 1;
  log(`Content audit: ${findings.length} files need metadata cleanup.`);
  findings.forEach((finding) => {
    log(`${finding.file}: ${finding.issues.join(", ")}`);
  });

  return findings;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
