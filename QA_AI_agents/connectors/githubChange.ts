/**
 * Fetch code changes from the configured DEV repo (DEV_REPO=owner/name).
 * Supports PR URL/number or latest commits on the default branch.
 * Caches successful fetches so rate-limit failures can fall back to disk.
 */
import fs from "node:fs";
import path from "node:path";
import { DEV_REPO, QA_DOCS_DIR } from "../core/config";
import { getOctokit, parseOwnerRepo } from "./github";

export type ChangedFile = {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  changes: number;
  patch?: string;
  /** Set when GitHub reports a rename. Coverage maps may still use the old path. */
  previousFilename?: string;
};

function toChangedFile(f: {
  filename?: string | null;
  status?: string | null;
  additions?: number | null;
  deletions?: number | null;
  changes?: number | null;
  patch?: string | null;
  previous_filename?: string | null;
}): ChangedFile {
  return {
    filename: f.filename ?? "unknown",
    status: f.status ?? "modified",
    additions: f.additions ?? 0,
    deletions: f.deletions ?? 0,
    changes: f.changes ?? 0,
    patch: truncatePatch(f.patch ?? undefined),
    previousFilename: f.previous_filename || undefined,
  };
}

export type DevChangeSet = {
  ok: boolean;
  message: string;
  repo: string;
  refLabel: string;
  htmlUrl: string;
  files: ChangedFile[];
  summary: string;
  /** True when GitHub had more changed files than this payload includes. */
  filesTruncated?: boolean;
  fromCache?: boolean;
  /** When this payload was written to disk. */
  cachedAt?: string;
  /** Full SHA of the change head (PR head or latest commit). */
  headSha?: string;
  /** Full SHA of the parent or PR base. A coverage map at either revision can match. */
  baseSha?: string;
};

function hasGithubToken(): boolean {
  return Boolean(process.env.GITHUB_TOKEN?.trim());
}

function isRateLimitError(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  const status = (e as { status?: number })?.status;
  return (
    status === 403 ||
    status === 429 ||
    /rate limit|secondary rate|API rate limit/i.test(msg)
  );
}

function rateLimitHint(): string {
  if (hasGithubToken()) {
    return "GitHub API rate limit hit even with GITHUB_TOKEN — wait a minute and retry.";
  }
  return (
    "GitHub API rate limit hit (unauthenticated). " +
    "Set GITHUB_TOKEN in .env (https://github.com/settings/tokens — classic PAT with public_repo), " +
    "restart Studio, then retry."
  );
}

function cacheDir(): string {
  // Generic cache for DEV_REPO diffs (not tied to a specific demo repo name).
  const dir = path.join(QA_DOCS_DIR, "github", "live", "dev-change");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** Legacy demo path — still read as fallback after rename to dev-change. */
function legacyCacheDir(): string {
  return path.join(QA_DOCS_DIR, "github", "live", "dev-deepeval");
}

function cacheJsonPath(label: string): string {
  const safe = label.replace(/[^\w.-]+/g, "_");
  return path.join(cacheDir(), `change-${safe}.json`);
}

function writeChangeCache(change: DevChangeSet) {
  if (!change.ok || !change.files.length) return;
  const payload = {
    ...change,
    cachedAt: new Date().toISOString(),
  };
  fs.writeFileSync(
    cacheJsonPath(change.refLabel),
    JSON.stringify(payload, null, 2)
  );
  fs.writeFileSync(
    path.join(cacheDir(), "latest-change.json"),
    JSON.stringify(payload, null, 2)
  );
  fs.writeFileSync(
    path.join(cacheDir(), "latest-change.md"),
    change.summary + "\n"
  );
}

function readJsonCache(file: string): DevChangeSet | null {
  if (!fs.existsSync(file)) return null;
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf-8"));
    if (!data?.files?.length) return null;
    const cachedAt = typeof data.cachedAt === "string" ? data.cachedAt : undefined;
    const ageMs = cachedAt ? Date.now() - Date.parse(cachedAt) : Number.NaN;
    const ageNote = Number.isFinite(ageMs)
      ? `, cached ${Math.max(0, Math.round(ageMs / 3_600_000))}h ago`
      : ", no cachedAt";
    return {
      ok: true,
      message: `Loaded cached change ${data.refLabel}${ageNote} (GitHub API unavailable)`,
      repo: data.repo,
      refLabel: data.refLabel,
      htmlUrl: data.htmlUrl,
      files: data.files,
      summary: data.summary,
      fromCache: true,
      cachedAt,
      headSha: typeof data.headSha === "string" ? data.headSha : undefined,
      baseSha: typeof data.baseSha === "string" ? data.baseSha : undefined,
    };
  } catch {
    return null;
  }
}

function cacheIsForPr(cached: DevChangeSet, prNumber: number): boolean {
  return new RegExp(`\\bPR #${prNumber}\\b`).test(cached.refLabel);
}

const LATEST_CACHE_MAX_MS = 24 * 60 * 60 * 1000;

function cacheAgeMs(cached: DevChangeSet): number | null {
  if (!cached.cachedAt) return null;
  const t = Date.parse(cached.cachedAt);
  if (!Number.isFinite(t)) return null;
  return Date.now() - t;
}

function loadCachedChange(prNumber?: number): DevChangeSet | null {
  // A requested PR must hit that PR's cache. latest-change.json can be a
  // different PR, and selecting tests for it would report ok for the wrong diff.
  if (prNumber) {
    const hit =
      readJsonCache(cacheJsonPath(`PR_${prNumber}`)) ??
      readJsonCache(
        path.join(legacyCacheDir(), `change-PR_${prNumber}.json`)
      );
    return hit && cacheIsForPr(hit, prNumber) ? hit : null;
  }
  const latest =
    readJsonCache(path.join(cacheDir(), "latest-change.json")) ??
    readJsonCache(path.join(legacyCacheDir(), "latest-change.json"));
  if (!latest) return null;
  const age = cacheAgeMs(latest);
  // A checkout or an old "latest" file must not be treated as today's diff.
  if (age == null || age < 0 || age > LATEST_CACHE_MAX_MS) return null;
  return latest;
}

function truncatePatch(patch?: string, max = 1200): string | undefined {
  if (!patch) return undefined;
  return patch.length > max ? patch.slice(0, max) + "\n…(truncated)" : patch;
}

export function parsePrRef(input?: string): {
  owner?: string;
  repo?: string;
  prNumber?: number;
} {
  if (!input?.trim()) return {};
  const s = input.trim();
  const url = s.match(/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/i);
  if (url) {
    return {
      owner: url[1],
      repo: url[2],
      prNumber: Number(url[3]),
    };
  }
  if (/^\d+$/.test(s)) return { prNumber: Number(s) };
  return {};
}

function formatCommitSummary(
  owner: string,
  repo: string,
  ref: string,
  message: string,
  htmlUrl: string,
  files: ChangedFile[]
): string {
  return [
    `# Dev change set — ${owner}/${repo} @ ${ref}`,
    ``,
    `- Message: ${message.split("\n")[0]}`,
    `- URL: ${htmlUrl}`,
    `- Files changed: ${files.length}`,
    ``,
    `## Files`,
    ...files.map(
      (f) =>
        `- \`${f.filename}\` (${f.status}, +${f.additions}/-${f.deletions})`
    ),
    ``,
    `## Patches (truncated)`,
    ...files.flatMap((f) =>
      f.patch
        ? [`### ${f.filename}`, "```diff", f.patch, "```", ``]
        : [`### ${f.filename}`, "_(no patch)_", ``]
    ),
  ].join("\n");
}

async function fetchLatestCommits(
  owner: string,
  repo: string,
  maxFiles: number
): Promise<DevChangeSet> {
  const octokit = getOctokit();
  const repoInfo = await octokit.repos.get({ owner, repo });
  const branch = repoInfo.data.default_branch;
  const commits = await octokit.repos.listCommits({
    owner,
    repo,
    sha: branch,
    per_page: 2,
  });
  if (commits.data.length < 1) {
    return {
      ok: false,
      message: "No commits found",
      repo: `${owner}/${repo}`,
      refLabel: branch,
      htmlUrl: repoInfo.data.html_url,
      files: [],
      summary: "",
    };
  }

  const head = commits.data[0].sha;
  const base = commits.data[1]?.sha;

  if (!base || base === head) {
    const commit = await octokit.repos.getCommit({ owner, repo, ref: head });
    const allFiles = commit.data.files ?? [];
    const files: ChangedFile[] = allFiles
      .slice(0, maxFiles)
      .map((f) => toChangedFile(f));
    const filesTruncated = allFiles.length > files.length;
    const summary = formatCommitSummary(
      owner,
      repo,
      head.slice(0, 7),
      commit.data.commit.message,
      commit.data.html_url,
      files
    );
    return {
      ok: true,
      message: `Loaded latest commit ${head.slice(0, 7)} (${files.length} files${filesTruncated ? ", file list truncated" : ""})`,
      filesTruncated,
      repo: `${owner}/${repo}`,
      refLabel: head.slice(0, 7),
      htmlUrl: commit.data.html_url,
      files,
      summary,
      headSha: head,
      baseSha: commit.data.parents?.[0]?.sha,
    };
  }

  const compare = await octokit.repos.compareCommits({
    owner,
    repo,
    base,
    head,
  });
  const allFiles = compare.data.files ?? [];
  const files: ChangedFile[] = allFiles
    .slice(0, maxFiles)
    .map((f) => toChangedFile(f));
  const filesTruncated = allFiles.length > files.length;
  const summary = formatCommitSummary(
    owner,
    repo,
    `${base.slice(0, 7)}...${head.slice(0, 7)}`,
    commits.data[0].commit.message,
    compare.data.html_url,
    files
  );
  return {
    ok: true,
    message: `Compared latest commits (${files.length} files${filesTruncated ? ", file list truncated" : ""})`,
    filesTruncated,
    repo: `${owner}/${repo}`,
    refLabel: `${base.slice(0, 7)}...${head.slice(0, 7)}`,
    htmlUrl: compare.data.html_url,
    files,
    summary,
    headSha: head,
    baseSha: base,
  };
}

async function listPullRequestFiles(
  octokit: ReturnType<typeof getOctokit>,
  owner: string,
  repo: string,
  pullNumber: number,
  maxFiles: number
): Promise<{ files: ChangedFile[]; truncated: boolean }> {
  const files: ChangedFile[] = [];
  let page = 1;
  let truncated = false;
  while (files.length < maxFiles && page <= 10) {
    const res = await octokit.pulls.listFiles({
      owner,
      repo,
      pull_number: pullNumber,
      per_page: 100,
      page,
    });
    if (!res.data.length) break;
    const room = maxFiles - files.length;
    const take = res.data.slice(0, room);
    files.push(...take.map((f) => toChangedFile(f)));
    if (take.length < res.data.length) {
      truncated = true;
      break;
    }
    if (res.data.length < 100) break;
    if (files.length >= maxFiles) {
      truncated = true;
      break;
    }
    page += 1;
  }
  return { files, truncated };
}

/** Load PR files or latest commits' file changes from DEV_REPO. */
export async function fetchDevChangeSet(opts?: {
  prOrUrl?: string;
  maxFiles?: number;
}): Promise<DevChangeSet> {
  const parsed = parsePrRef(opts?.prOrUrl);
  let owner = parsed.owner;
  let repo = parsed.repo;
  if ((!owner || !repo) && DEV_REPO) {
    try {
      const defaults = parseOwnerRepo(DEV_REPO);
      owner = owner ?? defaults.owner;
      repo = repo ?? defaults.repo;
    } catch {
      /* handled below */
    }
  }
  if (!owner || !repo) {
    return {
      ok: false,
      message:
        "Set DEV_REPO=owner/name in .env, or pass a GitHub PR URL / owner/repo#123.",
      repo: DEV_REPO || "",
      refLabel: "",
      htmlUrl: "",
      files: [],
      summary: "",
    };
  }
  const maxFiles = opts?.maxFiles ?? 100;
  const octokit = getOctokit();

  try {
    if (parsed.prNumber) {
      const pr = await octokit.pulls.get({
        owner,
        repo,
        pull_number: parsed.prNumber,
      });
      const listed = await listPullRequestFiles(
        octokit,
        owner,
        repo,
        parsed.prNumber,
        maxFiles
      );
      const files = listed.files;
      const filesTruncated = listed.truncated;
      const summary = [
        `# Dev change set — ${owner}/${repo} PR #${parsed.prNumber}`,
        ``,
        `- Title: ${pr.data.title}`,
        `- Author: ${pr.data.user?.login ?? "n/a"}`,
        `- Base ← Head: ${pr.data.base.ref} ← ${pr.data.head.ref}`,
        `- URL: ${pr.data.html_url}`,
        `- Files changed: ${files.length}`,
        ``,
        `## Files`,
        ...files.map(
          (f) =>
            `- \`${f.filename}\` (${f.status}, +${f.additions}/-${f.deletions})`
        ),
        ``,
        `## Patches (truncated)`,
        ...files.flatMap((f) =>
          f.patch
            ? [`### ${f.filename}`, "```diff", f.patch, "```", ``]
            : [`### ${f.filename}`, "_(no patch)_", ``]
        ),
      ].join("\n");

      const result: DevChangeSet = {
        ok: true,
        message: `Loaded PR #${parsed.prNumber} with ${files.length} file(s)${filesTruncated ? " (file list truncated)" : ""}`,
        filesTruncated,
        repo: `${owner}/${repo}`,
        refLabel: `PR #${parsed.prNumber}`,
        htmlUrl: pr.data.html_url,
        files,
        summary,
        headSha: pr.data.head.sha,
        baseSha: pr.data.base.sha,
      };
      writeChangeCache(result);
      return result;
    }

    const latest = await fetchLatestCommits(owner, repo, maxFiles);
    if (latest.ok) writeChangeCache(latest);
    return latest;
  } catch (e) {
    const rateLimited = isRateLimitError(e);
    const cached = loadCachedChange(parsed.prNumber);
    if (cached) {
      return {
        ...cached,
        message:
          `${cached.message}. ` +
          (rateLimited ? rateLimitHint() : String((e as Error)?.message ?? e)),
      };
    }

    return {
      ok: false,
      message: rateLimited
        ? rateLimitHint()
        : `Failed to fetch dev changes: ${e instanceof Error ? e.message : String(e)}`,
      repo: `${owner}/${repo}`,
      refLabel: parsed.prNumber ? `PR #${parsed.prNumber}` : "n/a",
      htmlUrl: parsed.prNumber
        ? `https://github.com/${owner}/${repo}/pull/${parsed.prNumber}`
        : `https://github.com/${owner}/${repo}`,
      files: [],
      summary: "",
    };
  }
}

/** Persist latest change set for RAG indexing. */
export async function syncDevChangeToDocs(prOrUrl?: string): Promise<{
  ok: boolean;
  written: string[];
  message: string;
  change?: DevChangeSet;
}> {
  const change = await fetchDevChangeSet({ prOrUrl });
  if (!change.ok) {
    return { ok: false, written: [], message: change.message, change };
  }
  writeChangeCache(change);
  const file = path.join(cacheDir(), "latest-change.md");
  return {
    ok: true,
    written: [file, cacheJsonPath(change.refLabel)],
    message: `Synced dev change ${change.refLabel} (${change.files.length} files)${
      change.fromCache ? " [cache]" : ""
    }`,
    change,
  };
}
