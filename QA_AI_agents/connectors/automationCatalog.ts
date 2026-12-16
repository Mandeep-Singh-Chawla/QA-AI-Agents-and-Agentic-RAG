/**
 * Build a catalog of automated tests from QA automation repos
 * listed in AUTOMATION_REPOS (Selenium / RestAssured / Appium / Playwright / pytest / etc.).
 */
import fs from "node:fs";
import path from "node:path";
import { AUTOMATION_REPOS, QA_DOCS_DIR } from "../core/config";
import { getOctokit, parseOwnerRepo } from "./github";

export type AutomationFramework =
  | "selenium"
  | "restassured"
  | "appium"
  | "playwright"
  | "cypress"
  | "pytest"
  | "cucumber"
  | "junit"
  | "jest"
  | "other";

/** How the repo runs tests, inferred from build files in its tree. */
export type TestRunner =
  | "maven"
  | "gradle"
  | "playwright"
  | "cypress"
  | "vitest"
  | "jest"
  | "pytest"
  | "cucumber-js"
  | "npm"
  | "unknown";

export type AutomationTestEntry = {
  /** Unique across repos: `owner/repo::path`. */
  id: string;
  repo: string;
  path: string;
  name: string;
  framework: AutomationFramework;
  runner: TestRunner;
  tags: string[];
  url: string;
};

/** Test files by name, not every file under a test folder. */
const TEST_FILE_RE =
  /(Test|Tests|IT|TC|Spec)\.(java|kt)$|(^|\/)test_[^/]+\.py$|_test\.py$|\.(spec|test|cy)\.[cm]?[jt]sx?$|\.feature$/i;

/** Page objects, base classes, helpers, and fixtures are not runnable tests. */
const NON_TEST_RE =
  /(^|\/)(pages?|page[-_]?objects?|pom|helpers?|utils?|support|fixtures?|testdata|test-data|config|constants)\//i;
const NON_TEST_NAME_RE =
  /(^|\/)(Base|Abstract)[A-Z]\w*\.(java|kt|ts|js|py)$|(Page|Helper|Helpers|Util|Utils|Config|Constants|Fixture|Fixtures|Data)\.(java|kt|ts|js|py)$|(^|\/)(conftest|__init__)\.py$/;

const GENERIC_TOKENS = new Set([
  "src",
  "main",
  "test",
  "tests",
  "spec",
  "specs",
  "java",
  "kotlin",
  "com",
  "org",
  "net",
  "app",
  "lib",
  "libs",
  "index",
  "impl",
  "core",
  "common",
  "shared",
  "util",
  "utils",
  "base",
  "module",
  "modules",
  "package",
  "packages",
  "resources",
  "scripts",
  "script",
  "class",
  "classes",
  "service",
  "services",
  "controller",
  "controllers",
  "model",
  "models",
  "dto",
  "types",
  "type",
  "unit",
  "integration",
  "e2e",
  "feature",
  "features",
  "case",
  "cases",
  "suite",
  "suites",
  "the",
  "and",
  "for",
  "with",
]);

/**
 * Split a path into lowercase words: folders, `_`/`-`/`.` parts, and camelCase.
 * `src/auth/LoginController.java` → src, auth, login, controller, java.
 * Generic words (src, test, controller, ...) are dropped unless `keepGeneric`.
 */
export function pathTokens(
  filePath: string,
  opts?: { minLength?: number; keepGeneric?: boolean }
): string[] {
  const minLength = opts?.minLength ?? 3;
  const words = filePath
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= minLength && !/^\d+$/.test(w));
  const out = new Set<string>();
  for (const w of words) {
    if (!opts?.keepGeneric && GENERIC_TOKENS.has(w)) continue;
    out.add(w);
    if (w.length > 4 && w.endsWith("s")) out.add(w.slice(0, -1));
  }
  return [...out];
}

export function isTestFilePath(filePath: string): boolean {
  return (
    TEST_FILE_RE.test(filePath) &&
    !NON_TEST_RE.test(filePath) &&
    !NON_TEST_NAME_RE.test(filePath)
  );
}

const RUNNER_FILES: { re: RegExp; runner: TestRunner }[] = [
  { re: /^playwright\.config\.[cm]?[jt]s$/, runner: "playwright" },
  { re: /^cypress\.config\.[cm]?[jt]s$/, runner: "cypress" },
  { re: /^vitest\.config\.[cm]?[jt]s$/, runner: "vitest" },
  { re: /^jest\.config\.[cm]?[jt]s$/, runner: "jest" },
  { re: /^pom\.xml$/, runner: "maven" },
  { re: /^build\.gradle(\.kts)?$/, runner: "gradle" },
  { re: /^(pytest\.ini|tox\.ini|pyproject\.toml)$/, runner: "pytest" },
  { re: /^package\.json$/, runner: "npm" },
];

/** Directory → runners configured in that directory (not the whole repo). */
function indexRunners(paths: string[]): Map<string, TestRunner[]> {
  const byDir = new Map<string, TestRunner[]>();
  for (const p of paths) {
    const base = path.posix.basename(p).toLowerCase();
    const hit = RUNNER_FILES.find((r) => r.re.test(base));
    if (!hit) continue;
    const dir = path.posix.dirname(p);
    const list = byDir.get(dir) ?? [];
    if (!list.includes(hit.runner)) list.push(hit.runner);
    byDir.set(dir, list);
  }
  return byDir;
}

/**
 * Nearest config wins, so a Playwright package inside a Maven repo stays
 * Playwright and a second package is not labelled with the root runner.
 */
function nearestRunner(
  filePath: string,
  byDir: Map<string, TestRunner[]>
): TestRunner {
  const p = filePath.toLowerCase();
  const java = /\.(java|kt)$/.test(p);
  const py = p.endsWith(".py");
  const feature = p.endsWith(".feature");
  const js = /\.[cm]?[jt]sx?$/.test(p);
  let dir = path.posix.dirname(filePath);
  let sawNpm = false;
  for (;;) {
    const found = byDir.get(dir) ?? [];
    if (java && found.includes("maven")) return "maven";
    if (java && found.includes("gradle")) return "gradle";
    if (py && found.includes("pytest")) return "pytest";
    if (feature && found.includes("maven")) return "maven";
    if (feature && found.includes("gradle")) return "gradle";
    if (js) {
      for (const r of ["playwright", "cypress", "vitest", "jest"] as const) {
        if (found.includes(r)) return r;
      }
      if (found.includes("npm")) sawNpm = true;
    }
    if (!dir || dir === "." || dir === "/") break;
    const parent = path.posix.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  if (py) return "pytest";
  if (feature && sawNpm) return "cucumber-js";
  if (js && sawNpm) return "npm";
  return "unknown";
}

/**
 * File extension and the nearest runner win. The repo name is only a hint
 * for Java/Kotlin, where the extension cannot tell Selenium from JUnit.
 */
function frameworkOf(
  repo: string,
  filePath: string,
  runner: TestRunner
): AutomationFramework {
  const p = filePath.toLowerCase();
  if (runner === "playwright") return "playwright";
  if (runner === "cypress" || /\.cy\.[cm]?[jt]sx?$/.test(p)) return "cypress";
  if (p.endsWith(".feature")) return "cucumber";
  if (p.endsWith(".py") || runner === "pytest") return "pytest";
  if (runner === "jest" || runner === "vitest") return "jest";
  if (/\.(java|kt)$/.test(p)) {
    const r = repo.toLowerCase();
    if (r.includes("selenium")) return "selenium";
    if (r.includes("restassured") || r.includes("rest-assured"))
      return "restassured";
    if (r.includes("appium")) return "appium";
    return "junit";
  }
  if (runner === "npm" && /\.(spec|test)\.[cm]?[jt]sx?$/.test(p)) return "jest";
  return "other";
}

/** Test method or scenario names inside a test file. Best-effort, not an AST. */
export function testMethodNames(content: string, filePath: string): string[] {
  const ext = path.extname(filePath).toLowerCase();
  const found: string[] = [];
  const add = (name: string) => {
    const n = name.trim();
    if (n && !found.includes(n) && found.length < 40) found.push(n);
  };
  if (ext === ".java" || ext === ".kt") {
    let pending = false;
    const skip = new Set(["if", "for", "while", "switch", "catch", "super", "this"]);
    for (const line of content.split("\n")) {
      if (/@(Test|ParameterizedTest|RepeatedTest|TestFactory|TestTemplate)\b/.test(line)) {
        pending = true;
      }
      if (!pending || /^\s*(@|\/\/)/.test(line)) continue;
      // Return type may not be void: Stream<DynamicTest> paymentTests()
      const m = line.match(/([A-Za-z_][\w]*)\s*(?:<[^()\n]{0,80}>)?\s*\(/);
      if (!m || skip.has(m[1])) continue;
      add(m[1]);
      pending = false;
    }
  } else if (ext === ".py") {
    for (const m of content.matchAll(/^\s*def\s+(test_[A-Za-z0-9_]+)\s*\(/gm)) {
      add(m[1]);
    }
  } else if (/\.[cm]?[jt]sx?$/.test(filePath)) {
    for (const m of content.matchAll(
      /\b(?:it|test)(?:\.each\s*\([^)]{0,200}\))?\s*\(\s*(['"`])([^'"`\n]{1,120})\1/g
    )) {
      add(m[2]);
    }
  } else if (ext === ".feature") {
    for (const m of content.matchAll(
      /^\s*Scenario(?: Outline)?:\s*(.+)$/gm
    )) {
      add(m[1]);
    }
  }
  return found;
}

function tagsFromPath(filePath: string): string[] {
  const lower = filePath.toLowerCase();
  const segments = new Set(pathTokens(filePath, { minLength: 2, keepGeneric: true }));
  const tags = new Set<string>();
  // Short words must be their own word so "scenarios" is not "ios"
  // and "build" is not "ui".
  const segmentKeywords = ["api", "ui", "ios", "eval", "pii", "auth", "login"];
  const phraseKeywords = [
    "checkout",
    "cart",
    "payment",
    "mobile",
    "android",
    "appium",
    "selenium",
    "smoke",
    "regression",
    "lockout",
    "metric",
    "prompt",
    "dataset",
    "guard",
    "security",
    "faithfulness",
    "hallucination",
    "relevancy",
    "g_eval",
    "geval",
    "toxicity",
    "bias",
  ];
  for (const k of segmentKeywords) {
    if (segments.has(k)) tags.add(k);
  }
  for (const k of phraseKeywords) {
    if (lower.includes(k)) tags.add(k);
  }
  const base = path.basename(filePath, path.extname(filePath));
  tags.add(base.toLowerCase());
  return [...tags];
}

export async function buildAutomationCatalog(opts?: {
  /** Omit to keep every test file. */
  maxPerRepo?: number;
}): Promise<{
  ok: boolean;
  message: string;
  tests: AutomationTestEntry[];
  /** False when a repo was skipped, the tree was truncated, or maxPerRepo cut files. */
  complete: boolean;
}> {
  const octokit = getOctokit();
  const maxPerRepo = opts?.maxPerRepo ?? Number.POSITIVE_INFINITY;
  const tests: AutomationTestEntry[] = [];
  const skipped: string[] = [];
  let cut = 0;

  for (const full of AUTOMATION_REPOS) {
    try {
      const { owner, repo } = parseOwnerRepo(full);
      const info = await octokit.repos.get({ owner, repo });
      const branch = info.data.default_branch;
      const ref = await octokit.git.getRef({
        owner,
        repo,
        ref: `heads/${branch}`,
      });
      const tree = await octokit.git.getTree({
        owner,
        repo,
        tree_sha: ref.data.object.sha,
        recursive: "true",
      });

      const blobs = (tree.data.tree ?? [])
        .filter((t) => t.type === "blob" && t.path)
        .map((t) => t.path!);
      const runners = indexRunners(blobs);
      const testPaths = blobs.filter(isTestFilePath);
      if (testPaths.length > maxPerRepo) cut += testPaths.length - maxPerRepo;
      if (tree.data.truncated) {
        skipped.push(`${owner}/${repo} (GitHub tree truncated)`);
      }

      for (const p of testPaths.slice(0, maxPerRepo)) {
        const runner = nearestRunner(p, runners);
        tests.push({
          id: `${owner}/${repo}::${p}`,
          repo: `${owner}/${repo}`,
          path: p,
          name: path.basename(p, path.extname(p)),
          framework: frameworkOf(repo, p, runner),
          runner,
          tags: tagsFromPath(p),
          url: `https://github.com/${owner}/${repo}/blob/${branch}/${p}`,
        });
      }
    } catch (e) {
      skipped.push(full);
      console.warn(
        `[automation-catalog] skip ${full}:`,
        e instanceof Error ? e.message : e
      );
    }
  }

  const extras = [
    cut ? `${cut} test file(s) left out by maxPerRepo` : "",
    skipped.length ? `skipped: ${skipped.join(", ")}` : "",
  ].filter(Boolean);
  return {
    ok: tests.length > 0,
    message: tests.length
      ? `Catalogued ${tests.length} test file(s) across ${AUTOMATION_REPOS.length} automation repo(s)` +
        (extras.length ? ` (${extras.join("; ")})` : "")
      : `No test files found in automation repos (check AUTOMATION_REPOS / rate limit)` +
        (extras.length ? ` (${extras.join("; ")})` : ""),
    tests,
    complete: cut === 0 && skipped.length === 0,
  };
}

export function formatCatalogMarkdown(tests: AutomationTestEntry[]): string {
  const lines = [
    `# Automation test catalog`,
    ``,
    `Source repos: ${AUTOMATION_REPOS.join(", ")}`,
    `Count: ${tests.length}`,
    `Synced: ${new Date().toISOString()}`,
    ``,
  ];
  const byRepo = new Map<string, AutomationTestEntry[]>();
  for (const t of tests) {
    const arr = byRepo.get(t.repo) ?? [];
    arr.push(t);
    byRepo.set(t.repo, arr);
  }
  for (const [repo, list] of byRepo) {
    lines.push(`## ${repo}`);
    lines.push(``);
    for (const t of list) {
      lines.push(
        `- **${t.name}** (${t.framework}, ${t.runner}) — \`${t.path}\` — tags: ${t.tags.slice(0, 8).join(", ")} — ${t.url}`
      );
    }
    lines.push(``);
  }
  return lines.join("\n");
}

/** Write the catalog under qa-docs. Pass `tests` to reuse a catalog already built. */
export async function syncAutomationCatalogToDocs(opts?: {
  tests?: AutomationTestEntry[];
}): Promise<{
  ok: boolean;
  written: string[];
  message: string;
  tests: AutomationTestEntry[];
}> {
  const built = opts?.tests
    ? {
        ok: opts.tests.length > 0,
        message: `Catalogued ${opts.tests.length} test file(s)`,
        tests: opts.tests,
      }
    : await buildAutomationCatalog();
  const outDir = path.join(QA_DOCS_DIR, "github", "live");
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, "automation-test-catalog.md");
  fs.writeFileSync(file, formatCatalogMarkdown(built.tests) + "\n");

  // Lightweight per-repo index for RAG
  const written = [file];
  const byRepo = new Map<string, AutomationTestEntry[]>();
  for (const t of built.tests) {
    const arr = byRepo.get(t.repo) ?? [];
    arr.push(t);
    byRepo.set(t.repo, arr);
  }
  for (const [repo, list] of byRepo) {
    const short = repo.split("/")[1] ?? repo;
    const dir = path.join(outDir, short);
    fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, "test-catalog.md");
    fs.writeFileSync(f, formatCatalogMarkdown(list) + "\n");
    written.push(f);
  }

  return {
    ok: built.ok,
    written,
    message: built.message,
    tests: built.tests,
  };
}

export const __catalog = { indexRunners, nearestRunner, frameworkOf };
