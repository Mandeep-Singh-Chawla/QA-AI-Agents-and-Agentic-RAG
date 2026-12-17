import assert from "node:assert/strict";
import test from "node:test";
import type { DevChangeSet } from "../connectors/githubChange";
import { classifyFile } from "../agents/Selective_Regression";
import {
  areasFromChange,
  isDocsOnlyChange,
  scoreAutomationForArea,
} from "../agents/Risk_Based_Testing";
import type { AutomationTestEntry } from "../connectors/automationCatalog";

function change(filename: string, patch = ""): DevChangeSet {
  return {
    ok: true,
    message: "",
    repo: "acme/app",
    refLabel: "PR #1",
    htmlUrl: "https://example.test/pr/1",
    summary: "",
    files: [
      {
        filename,
        status: "modified",
        additions: 2,
        deletions: 0,
        changes: 2,
        patch,
      },
    ],
  };
}

test("a code file is not docs because its name contains a doc word", () => {
  for (const filename of [
    "src/license/LicenseValidator.ts",
    "src/citations/CitationService.java",
    "src/main/ChangelogParser.ts",
    "src/readme/ReadmeRenderer.ts",
  ]) {
    assert.equal(isDocsOnlyChange(change(filename)), false);
    assert.equal(areasFromChange(change(filename)).has("docs"), false);
  }
  assert.equal(isDocsOnlyChange(change("docs/guide.md")), true);
  assert.equal(isDocsOnlyChange(change("LICENSE")), true);
});

test("a dependency manifest is not a docs-only change", () => {
  assert.equal(isDocsOnlyChange(change("package.json")), false);
  assert.equal(isDocsOnlyChange(change("pyproject.toml")), false);
  assert.equal(isDocsOnlyChange(change("setup.cfg")), false);
  assert.equal(isDocsOnlyChange(change("requirements.txt")), false);
  assert.equal(classifyFile("requirements.txt"), "build");
  assert.equal(isDocsOnlyChange(change("README.md")), true);
});

test("code names and text fixtures are not docs", () => {
  for (const filename of [
    "src/license.ts",
    "src/readme.js",
    "lib/changelog.py",
    "app/AUTHORS.java",
    "tests/fixtures/orders.txt",
    "src/test/resources/prices.txt",
    "CMakeLists.txt",
  ]) {
    assert.equal(classifyFile(filename) === "docs", false);
    assert.equal(isDocsOnlyChange(change(filename)), false);
    assert.equal(areasFromChange(change(filename)).has("docs"), false);
  }
  assert.equal(classifyFile("CMakeLists.txt"), "build");
  assert.equal(classifyFile("tests/fixtures/orders.txt"), "test");
  assert.equal(classifyFile("docs/notes.txt"), "docs");
  assert.equal(isDocsOnlyChange(change("LICENSE")), true);
});

test("a short area name does not match inside a longer path token", () => {
  const build: AutomationTestEntry = {
    id: "acme/ui::src/build/Guide.spec.ts",
    repo: "acme/ui",
    path: "src/build/Guide.spec.ts",
    name: "Guide",
    framework: "playwright",
    runner: "playwright",
    tags: ["build"],
    url: "https://example.test/build",
  };
  const screen: AutomationTestEntry = {
    ...build,
    id: "acme/ui::src/ui/Login.spec.ts",
    path: "src/ui/Login.spec.ts",
    name: "Login",
    tags: ["ui"],
  };
  assert.equal(scoreAutomationForArea(build, "ui"), 0);
  assert.ok(scoreAutomationForArea(screen, "ui") >= 8);
});

test("ui is a whole word, and a TypeScript file is not UI by extension", () => {
  const build = areasFromChange(change("src/build/Guide.ts", "+ const guide = 1"));
  assert.equal(build.has("ui"), false);
  const screen = areasFromChange(change("src/ui/Login.tsx"));
  assert.equal(screen.has("ui"), true);
});
