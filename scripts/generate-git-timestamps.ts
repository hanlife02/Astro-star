import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  statSync,
  writeFileSync,
  type Stats,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  CONTENT_TIME_ZONE,
  toContentIsoString,
} from "../src/utils/content-time-zone.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CONTENT_DIR = join(ROOT, "src", "content");
const OUT_DIR = join(ROOT, "src", "gitlog");
const OUT_FILE = join(OUT_DIR, "git-timestamps.json");
const GIT_LOG_MAX_BUFFER_BYTES = 32 * 1024 * 1024;

export interface TimestampEntry {
  createdAt: string | null;
  updatedAt: string | null;
}

function collectFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];

  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(full));
    } else if (/\.(md|mdx)$/i.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

export function resolveStatTimestamps(
  stats: Pick<Stats, "birthtime" | "birthtimeMs" | "mtime">,
): TimestampEntry {
  const createdDate = stats.birthtimeMs > 0 ? stats.birthtime : stats.mtime;
  return {
    createdAt: toContentIsoString(createdDate),
    updatedAt: toContentIsoString(stats.mtime),
  };
}

export function parseBatchGitLogTimestamps(
  gitLog: string,
  targetKeys: Iterable<string>,
): Map<string, TimestampEntry> {
  const entries = new Map<string, TimestampEntry>();
  const activePaths = new Map<string, Set<string>>();

  for (const key of targetKeys) {
    activePaths.set(key, new Set([key]));
  }

  let currentCommitDate: string | null = null;

  const recordTimestamp = (targets: Set<string>, commitDate: string) => {
    for (const canonicalKey of targets) {
      const existing = entries.get(canonicalKey);
      if (!existing) {
        entries.set(canonicalKey, {
          updatedAt: commitDate,
          createdAt: commitDate,
        });
      } else {
        existing.createdAt = commitDate;
      }
    }
  };

  for (const rawLine of gitLog.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith("COMMIT:")) {
      const parsedDate = line.slice("COMMIT:".length).trim();
      currentCommitDate = parsedDate || null;
      continue;
    }

    if (!currentCommitDate) continue;

    const parts = line.split("\t");
    const status = parts[0] ?? "";

    if (
      (status.startsWith("R") || status.startsWith("C")) &&
      parts.length >= 3
    ) {
      const oldPath = parts[1];
      const newPath = parts[2];
      const targets = activePaths.get(newPath);

      if (targets && targets.size > 0) {
        recordTimestamp(targets, currentCommitDate);
        activePaths.delete(newPath);

        let oldTargets = activePaths.get(oldPath);
        if (!oldTargets) {
          oldTargets = new Set<string>();
          activePaths.set(oldPath, oldTargets);
        }
        for (const canonicalKey of targets) {
          oldTargets.add(canonicalKey);
        }
      }
      continue;
    }

    if (parts.length >= 2) {
      const filePath = parts[1];
      const targets = activePaths.get(filePath);
      if (targets && targets.size > 0 && status !== "D") {
        recordTimestamp(targets, currentCommitDate);
      }
    }
  }

  return entries;
}

function getStatTimestamps(filePath: string): TimestampEntry {
  try {
    const stats = statSync(filePath);
    return resolveStatTimestamps(stats);
  } catch {
    return { createdAt: null, updatedAt: null };
  }
}

export function collectGitTimestamps(
  rootDir: string = ROOT,
  contentDir: string = CONTENT_DIR,
): Record<string, TimestampEntry> {
  const files = collectFiles(contentDir);
  const fileByKey = new Map<string, string>();

  for (const file of files) {
    const key = relative(rootDir, file).replace(/\\/g, "/");
    fileByKey.set(key, file);
  }

  let batchEntries = new Map<string, TimestampEntry>();

  if (fileByKey.size > 0) {
    const relativeContentDir =
      relative(rootDir, contentDir).replace(/\\/g, "/") || ".";
    try {
      const gitLog = execFileSync(
        "git",
        [
          "-c",
          "core.quotepath=false",
          "log",
          "-M",
          "--date=iso-strict-local",
          "--format=COMMIT:%ad",
          "--name-status",
          "--",
          relativeContentDir,
        ],
        {
          cwd: rootDir,
          encoding: "utf8",
          env: { ...process.env, TZ: CONTENT_TIME_ZONE },
          maxBuffer: GIT_LOG_MAX_BUFFER_BYTES,
        },
      );
      batchEntries = parseBatchGitLogTimestamps(gitLog, fileByKey.keys());
    } catch {
      // git not available or repository has no commits yet
    }
  }

  const result: Record<string, TimestampEntry> = {};

  for (const [key, filePath] of fileByKey) {
    result[key] = batchEntries.get(key) ?? getStatTimestamps(filePath);
  }

  return result;
}

export function main() {
  const result = collectGitTimestamps(ROOT, CONTENT_DIR);
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(OUT_FILE, JSON.stringify(result, null, 2), "utf8");

  console.log(
    `Generated ${OUT_FILE} with ${Object.keys(result).length} entries.`,
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
