/**
 * Risk_Based_Testing — deep, moderate, smoke, or skip by area.
 * Historic prod defects + current dev code changes
 * → deep coverage on high-risk areas, smoke/skip on low-risk.
 */
import { createAgent, initChatModel } from "langchain";
import z from "zod";
import { AUTOMATION_REPOS, DEV_REPO, IMPACT_LLM_ENABLED, LITE_MODEL } from "../core/config";
import {
  buildAutomationCatalog,
  syncAutomationCatalogToDocs,
  type AutomationTestEntry,
} from "../connectors/automationCatalog";
import {
  loadDefectRiskProfile,
  syncDefectsToDocs,
  type HistoricDefect,
} from "../connectors/defects";
import {
  fetchDevChangeSet,
  syncDevChangeToDocs,
  type DevChangeSet,
} from "../connectors/githubChange";
import {
  classifyFile,
  selectTestsForDevChange,
  type SelectedTest,
} from "./Selective_Regression";

export type CoverageLevel = "deep" | "moderate" | "smoke" | "skip";

export type AreaCoveragePlan = {
  area: string;
  riskScore: number;
  defectCount: number;
  touchedByChange: boolean;
  coverageLevel: CoverageLevel;
  budgetSlots: number;
  relatedDefects: string[];
  rationale: string;
};

export type RecommendedCase = {
  id: string;
  title: string;
  area: string;
  priority: "Critical" | "High" | "Medium" | "Low";
  type: string;
  reason: string;
};

export type OptimizeCoverageResult = {
  ok: boolean;
  message: string;
  devRepo: string;
  changeRef: string;
  changeUrl: string;
  overallRisk: "Critical" | "High" | "Medium" | "Low";
  defectSummary: string;
  areaPlans: AreaCoveragePlan[];
  selectedAutomation: SelectedTest[];
  recommendedNewCases: RecommendedCase[];
  runCommands: string[];
  coverageStrategy: string[];
  notes: string[];
  /** Set when this result used the impact selector. The note text repeats these. */
  impactScope?: "selected" | "smoke" | "full";
  impactConfidence?: "high" | "medium" | "low";
};

const CHANGE_AREA_RULES: { pattern: RegExp; areas: string[] }[] = [
  {
    pattern: /\b(metric|evaluate|evaluation|scorer)\b/i,
    areas: ["llm-evaluation"],
  },
  { pattern: /prompt|dataset|golden/i, areas: ["test-data", "dataset", "api"] },
  { pattern: /guard|safety|security|pii|jailbreak/i, areas: ["security", "guard", "api"] },
  {
    pattern: /(^|\/)(auth|login|session)(\/|$)|\boauth\b|\bjwt\b|\bpassword\b/i,
    areas: ["auth", "login", "security"],
  },
  { pattern: /(^|\/)(api|http|client|rest)(\/|_)|\bendpoint\b/i, areas: ["api"] },
  { pattern: /\bui\b|frontend|\bcomponent\b|\.(tsx|jsx)$/i, areas: ["ui"] },
  { pattern: /mobile|android|ios|appium/i, areas: ["mobile"] },
  { pattern: /\b(checkout|cart|coupon|payments?)\b/i, areas: ["checkout", "payment"] },
];

export function areasFromChange(change: DevChangeSet): Set<string> {
  const areas = new Set<string>();
  for (const f of change.files) {
    // Don't treat repo folder name "deepeval" alone as evaluation logic change
    if (classifyFile(f.filename) === "docs") {
      areas.add("docs");
      continue;
    }
    const hay = `${f.filename}\n${f.patch ?? ""}`;
    for (const rule of CHANGE_AREA_RULES) {
      if (rule.pattern.test(hay)) rule.areas.forEach((a) => areas.add(a));
    }
  }
  return areas;
}

export function isDocsOnlyChange(change: DevChangeSet): boolean {
  return (
    change.files.length > 0 &&
    change.files.every((f) => classifyFile(f.filename) === "docs")
  );
}

function coverageLevelFor(
  riskScore: number,
  touched: boolean
): { level: CoverageLevel; slots: number } {
  // Primary: invest where THIS change touches historically weak areas
  if (touched) {
    const boosted = riskScore + Math.max(2, riskScore * 0.4);
    if (boosted >= 10) return { level: "deep", slots: 5 };
    if (boosted >= 6) return { level: "deep", slots: 4 };
    if (boosted >= 3) return { level: "moderate", slots: 2 };
    return { level: "smoke", slots: 1 };
  }
  // Untouched: do not deep-test whole product — only tiny smoke for critical hotspots
  if (riskScore >= 12) return { level: "smoke", slots: 1 };
  return { level: "skip", slots: 0 };
}

function overallFromPlans(
  plans: AreaCoveragePlan[]
): OptimizeCoverageResult["overallRisk"] {
  if (plans.some((p) => p.coverageLevel === "deep" && p.riskScore >= 8))
    return "Critical";
  if (plans.some((p) => p.coverageLevel === "deep")) return "High";
  if (plans.some((p) => p.coverageLevel === "moderate")) return "Medium";
  return "Low";
}

function areaTokens(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[\s/\\._]+/)
      .map((word) => word.replace(/[^a-z0-9-]+/g, ""))
      .filter(Boolean)
  );
}

/** Match an area as a whole token. Short names such as "ui" must not match inside "build". */
export function scoreAutomationForArea(
  test: AutomationTestEntry,
  area: string
): number {
  const tokens = areaTokens(`${test.name} ${test.path} ${test.tags.join(" ")}`);
  const areaToken = area.toLowerCase();
  const hay = `${test.name} ${test.path} ${test.tags.join(" ")}`.toLowerCase();
  let score = 0;
  if (tokens.has(areaToken)) score += 8;
  for (const tag of test.tags) {
    if (tag.toLowerCase() === areaToken) score += 4;
  }
  if (
    (area === "auth" || area === "login") &&
    /\b(login|auth|lock)\b/.test(hay)
  )
    score += 10;
  if (
    (area === "security" || area === "guard") &&
    /\b(security|guard|auth|login)\b/.test(hay)
  )
    score += 6;
  if (score === 0) return 0;
  if (area === "api" && (test.framework === "restassured" || test.framework === "pytest"))
    score += 6;
  if (area === "ui" && (test.framework === "selenium" || test.framework === "playwright"))
    score += 6;
  if (area === "mobile" && test.framework === "appium") score += 6;
  if ((area === "security" || area === "guard") && test.framework === "restassured")
    score += 3;
  if (test.tags.includes("smoke")) score += 1;
  return score;
}

function pickAutomationForPlans(
  catalog: AutomationTestEntry[],
  plans: AreaCoveragePlan[]
): SelectedTest[] {
  const selected: SelectedTest[] = [];
  const used = new Set<string>();

  const ordered = [...plans].sort((a, b) => b.riskScore - a.riskScore);
  for (const plan of ordered) {
    if (plan.budgetSlots <= 0) continue;
    const ranked = catalog
      .map((t) => ({
        t,
        score: scoreAutomationForArea(t, plan.area),
      }))
      .filter((x) => x.score >= 4)
      .sort((a, b) => b.score - a.score);

    let taken = 0;
    for (const { t, score } of ranked) {
      const key = `${t.repo}::${t.name}`;
      if (used.has(key)) continue;
      used.add(key);
      selected.push({
        repo: t.repo,
        name: t.name,
        path: t.path,
        framework: t.framework,
        reason: `Area **${plan.area}** (${plan.coverageLevel}) — historic defects=${plan.defectCount}, changeTouched=${plan.touchedByChange}`,
        priority:
          plan.coverageLevel === "deep"
            ? "High"
            : plan.coverageLevel === "moderate"
              ? "Medium"
              : "Low",
        url: t.url,
        score: score + plan.riskScore,
      });
      taken += 1;
      if (taken >= plan.budgetSlots) break;
    }
  }
  return selected;
}

function recommendCases(
  plans: AreaCoveragePlan[],
  defects: HistoricDefect[]
): RecommendedCase[] {
  const cases: RecommendedCase[] = [];
  let n = 1;
  for (const plan of plans.filter((p) => p.coverageLevel === "deep")) {
    const related = defects.filter((d) =>
      d.areas.some((a) => a === plan.area)
    );
    cases.push({
      id: `OPT-${String(n).padStart(3, "0")}`,
      title: `Deep regression — ${plan.area} happy path after change`,
      area: plan.area,
      priority: plan.riskScore >= 8 ? "Critical" : "High",
      type: "regression",
      reason: `High risk area (score=${plan.riskScore}). ${plan.rationale}`,
    });
    n += 1;
    cases.push({
      id: `OPT-${String(n).padStart(3, "0")}`,
      title: `Negative / edge — ${plan.area} (historic failure modes)`,
      area: plan.area,
      priority: "High",
      type: "negative",
      reason: related.length
        ? `Inspired by ${related
            .slice(0, 3)
            .map((d) => d.key)
            .join(", ")}: ${related[0]?.summary}`
        : `No named defect; still deep-cover ${plan.area} because change touched it with elevated risk.`,
    });
    n += 1;
    const securityRelated =
      ["security", "auth", "login", "guard"].includes(plan.area) ||
      related.some((d) =>
        /security|pii|password|xss|injection|oauth|jwt/i.test(
          `${d.summary}\n${d.description ?? ""}`
        )
      );
    if (plan.riskScore >= 8 && securityRelated) {
      cases.push({
        id: `OPT-${String(n).padStart(3, "0")}`,
        title: `Security/boundary — ${plan.area}`,
        area: plan.area,
        priority: "Critical",
        type: "security",
        reason: `Critical/high historic severity concentration in ${plan.area}.`,
      });
      n += 1;
    }
  }
  for (const plan of plans.filter((p) => p.coverageLevel === "moderate")) {
    cases.push({
      id: `OPT-${String(n).padStart(3, "0")}`,
      title: `Focused check — ${plan.area}`,
      area: plan.area,
      priority: "Medium",
      type: "positive",
      reason: plan.rationale,
    });
    n += 1;
  }
  for (const plan of plans.filter((p) => p.coverageLevel === "smoke")) {
    cases.push({
      id: `OPT-${String(n).padStart(3, "0")}`,
      title: `Smoke only — ${plan.area}`,
      area: plan.area,
      priority: "Low",
      type: "smoke",
      reason: `Low historic risk — avoid over-testing. ${plan.rationale}`,
    });
    n += 1;
  }
  return cases;
}

function buildRunCommands(
  selected: SelectedTest[],
  docsOnly?: boolean
): string[] {
  if (docsOnly) {
    return [
      `# Docs/version-only change — skip full automation suite\n` +
        `# Verify ${DEV_REPO || "DEV_REPO"} builds/docs as your team normally does, then run a small smoke set if needed.`,
    ];
  }
  const cmds: string[] = [];
  const groups = new Map<string, SelectedTest[]>();
  for (const t of selected) {
    const key = `${t.repo}\u0000${t.runner ?? t.framework ?? "unknown"}`;
    const arr = groups.get(key) ?? [];
    arr.push(t);
    groups.set(key, arr);
  }
  for (const [key, tests] of groups) {
    const repo = key.split("\u0000")[0] ?? "";
    const short = repo.split("/")[1] ?? repo;
    const runner = tests[0]?.runner ?? tests[0]?.framework ?? "";
    const paths = [...new Set(tests.map((t) => t.path))].slice(0, 15);
    const names = [...new Set(tests.map((t) => t.name))].slice(0, 15);
    const fw = runner.toLowerCase();
    const q = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
    let cmd = `# runner unknown — run ${names.map(q).join(" ")} with the repo's test tool`;
    if (fw === "maven" || fw === "junit" || fw === "testng")
      cmd = `mvn test -Dtest=${names.map(q).join(",")}`;
    else if (fw === "playwright")
      cmd = `npx playwright test ${paths.map(q).join(" ")}`;
    else if (fw === "pytest") cmd = `pytest ${paths.map(q).join(" ")}`;
    else if (fw === "cypress")
      cmd = `npx cypress run --spec ${paths.map(q).join(",")}`;
    else if (fw === "gradle")
      cmd = `./gradlew test ${names.map((n) => `--tests ${q(n)}`).join(" ")}`.trim();
    else if (fw === "jest" || fw === "vitest")
      cmd = `npx ${fw} ${paths.map(q).join(" ")}`;
    else if (fw === "npm" || fw === "cucumber-js")
      cmd = `npm test -- ${paths.map(q).join(" ")}`;
    cmds.push(`# ${short} (risk-optimized subset)\ncd <clone ${repo}> && ${cmd}`);
  }
  return cmds;
}

const llmSchema = z.object({
  coverageStrategy: z.array(z.string()),
  notes: z.array(z.string()),
});

async function strategyNotes(
  plans: AreaCoveragePlan[],
  change: DevChangeSet
): Promise<{ coverageStrategy: string[]; notes: string[] }> {
  const fallbackStrategy = [
    "Allocate deep automated + new cases only to high historic-defect × change-touched areas.",
    "Medium areas get 1–2 focused checks.",
    "Low / docs-only areas get smoke or skip — do not run full regression.",
    `Dev change ${change.refLabel}: optimize for signal, not suite size.`,
  ];
  if (!IMPACT_LLM_ENABLED) {
    return { coverageStrategy: fallbackStrategy, notes: [] };
  }
  try {
    const model = await initChatModel(LITE_MODEL, {
      temperature: 0,
      maxOutputTokens: 512,
    });
    const agent = createAgent({
      model,
      tools: [],
      systemPrompt:
        "You write short QA coverage strategy bullets for risk-based testing. Be concrete.",
      responseFormat: llmSchema,
    });
    const res = await agent.invoke({
      messages: [
        {
          role: "user",
          content:
            `Change files: ${change.files.map((f) => f.filename).join(", ")}\n` +
            `Area plans:\n` +
            plans
              .map(
                (p) =>
                  `- ${p.area}: ${p.coverageLevel}, risk=${p.riskScore}, defects=${p.defectCount}, touched=${p.touchedByChange}`
              )
              .join("\n"),
        },
      ],
    });
    const out = res.structuredResponse as z.infer<typeof llmSchema>;
    return {
      coverageStrategy: out.coverageStrategy?.length
        ? out.coverageStrategy
        : fallbackStrategy,
      notes: out.notes ?? [],
    };
  } catch {
    return { coverageStrategy: fallbackStrategy, notes: [] };
  }
}

/**
 * Main use case: historic defects + current code change → optimized coverage plan.
 */
export async function optimizeTestCoverage(opts?: {
  prOrUrl?: string;
  syncDocs?: boolean;
}): Promise<OptimizeCoverageResult> {
  const change = await fetchDevChangeSet({
    prOrUrl: opts?.prOrUrl,
  });
  if (!change.ok) {
    return {
      ok: false,
      message: change.message,
      devRepo: DEV_REPO,
      changeRef: change.refLabel,
      changeUrl: change.htmlUrl,
      overallRisk: "Medium",
      defectSummary: "",
      areaPlans: [],
      selectedAutomation: [],
      recommendedNewCases: [],
      runCommands: [],
      coverageStrategy: [],
      notes: [
        "Could not load dev diff from GitHub.",
        "Fix: add GITHUB_TOKEN to .env → https://github.com/settings/tokens (public_repo) → restart Studio.",
        "Or retry without a PR URL to use cached/latest commit if available.",
      ],
    };
  }

  if (opts?.syncDocs !== false) {
    await syncDevChangeToDocs(opts?.prOrUrl);
    await syncAutomationCatalogToDocs();
    await syncDefectsToDocs();
  }

  const profile = await loadDefectRiskProfile();
  const touched = areasFromChange(change);

  // Union of defect areas + touched areas
  const allAreas = new Set<string>([
    ...Object.keys(profile.areaScores),
    ...touched,
  ]);

  const areaPlans: AreaCoveragePlan[] = [];
  for (const area of allAreas) {
    const riskScore = profile.areaScores[area] ?? 0;
    const defectCount = profile.defectCountByArea[area] ?? 0;
    const isTouched = touched.has(area);
    // Ignore untouched zero-history areas entirely
    if (!isTouched && riskScore === 0) continue;
    // Docs-only untouched historic noise: keep but likely skip
    const { level, slots } = coverageLevelFor(riskScore, isTouched);
    const related = profile.defects
      .filter((d) => d.areas.includes(area))
      .slice(0, 5)
      .map((d) => d.key);
    areaPlans.push({
      area,
      riskScore: Math.round(riskScore + (isTouched ? 2 : 0)),
      defectCount,
      touchedByChange: isTouched,
      coverageLevel: level,
      budgetSlots: slots,
      relatedDefects: related,
      rationale: isTouched
        ? `Code change touches ${area}; historic defect weight=${riskScore}.`
        : `Not in this diff; historic defect weight=${riskScore} (monitor only / skip unless deep).`,
    });
  }

  // Docs/version-only diffs → minimize suite (historic DEF-108 lesson)
  if (isDocsOnlyChange(change)) {
    for (const p of areaPlans) {
      if (p.area === "docs") {
        p.coverageLevel = "smoke";
        p.budgetSlots = 1;
        p.touchedByChange = true;
        p.rationale =
          "Docs/version-only change — minimize regression (historic low-value full runs).";
      } else {
        p.coverageLevel = "skip";
        p.budgetSlots = 0;
        p.touchedByChange = false;
        p.rationale = "Skipped: not touched by docs-only change.";
      }
    }
  }

  areaPlans.sort((a, b) => b.riskScore - a.riskScore);

  const docsOnly = isDocsOnlyChange(change);
  let selectedAutomation: SelectedTest[] = [];
  const impactNotes: string[] = [];
  let impactScope: OptimizeCoverageResult["impactScope"];
  let impactConfidence: OptimizeCoverageResult["impactConfidence"];

  if (!docsOnly) {
    const catalog = await buildAutomationCatalog();
    selectedAutomation = pickAutomationForPlans(catalog.tests, areaPlans);

    // Fallback only for functional changes when catalog mapping is thin
    if (selectedAutomation.length < 2) {
      const impact = await selectTestsForDevChange({
        prOrUrl: opts?.prOrUrl,
        maxTests: 6,
        syncDocs: false,
      });
      selectedAutomation = impact.selectedTests;
      impactScope = impact.recommendedScope;
      impactConfidence = impact.confidence;
      impactNotes.push(
        `Impact run scope: ${impact.recommendedScope ?? "selected"} (confidence ${impact.confidence ?? "low"}).`,
        ...impact.notes.slice(0, 6)
      );
    }

    // Cap to budget. Coverage-backed tests are kept even when that exceeds the budget.
    const areaBudget = areaPlans.reduce((n, p) => n + p.budgetSlots, 0);
    const totalBudget =
      areaBudget === 0 && impactScope === "smoke" ? selectedAutomation.length : areaBudget;
    if (areaBudget === 0 && impactScope === "smoke" && selectedAutomation.length) {
      impactNotes.push(
        "No functional area budget. Kept the smoke tests selected for this build or dependency change."
      );
    }
    const mustKeep = selectedAutomation.filter((t) => t.tier === "mandatory");
    const rest = selectedAutomation
      .filter((t) => t.tier !== "mandatory")
      .sort((a, b) => b.score - a.score);
    const room = Math.max(0, Math.max(totalBudget, 0) - mustKeep.length);
    if (mustKeep.length > totalBudget) {
      impactNotes.push(
        `${mustKeep.length} coverage-backed tests are kept even though the area budget is ${totalBudget}.`
      );
    }
    selectedAutomation = [...mustKeep, ...rest.slice(0, room)];
  }

  const recommendedNewCases = recommendCases(areaPlans, profile.defects);
  const { coverageStrategy, notes: llmNotes } = await strategyNotes(
    areaPlans,
    change
  );

  const deep = areaPlans.filter((p) => p.coverageLevel === "deep").length;
  const skip = areaPlans.filter((p) => p.coverageLevel === "skip").length;

  return {
    ok: true,
    message: `Optimized coverage for ${change.repo} ${change.refLabel}: ${deep} deep area(s), ${skip} skipped/low-investment area(s)`,
    devRepo: change.repo,
    changeRef: change.refLabel,
    changeUrl: change.htmlUrl,
    overallRisk: docsOnly ? "Low" : overallFromPlans(areaPlans),
    defectSummary: profile.message,
    areaPlans,
    selectedAutomation,
    recommendedNewCases,
    runCommands: buildRunCommands(selectedAutomation, docsOnly),
    coverageStrategy: docsOnly
      ? [
          "Docs/version-only change detected — do not run functional Selenium/RestAssured/Appium suites.",
          "Limit validation to package metadata / import smoke and doc consistency.",
          ...coverageStrategy.filter((s) => !/full regression/i.test(s)),
        ]
      : coverageStrategy,
    notes: [
      profile.message,
      docsOnly
        ? "No automation suite selected: change is docs/version-only."
        : `Automation repos: ${AUTOMATION_REPOS.join(", ")}`,
      "High-risk areas get more slots; low-risk get smoke/skip.",
      ...(change.fromCache ? ["Dev diff loaded from local cache (GitHub API limited)."] : []),
      ...(change.filesTruncated
        ? [
            `Only ${change.files.length} changed files were loaded. The coverage plan does not cover the rest of the pull request.`,
          ]
        : []),
      ...impactNotes,
      ...llmNotes,
    ],
    impactScope,
    impactConfidence,
  };
}
