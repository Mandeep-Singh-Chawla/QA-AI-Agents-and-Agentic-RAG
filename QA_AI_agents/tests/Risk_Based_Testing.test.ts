import assert from "node:assert/strict";
import test from "node:test";
import type { DevChangeSet } from "../connectors/githubChange";
import { areasFromChange, isDocsOnlyChange } from "../agents/Risk_Based_Testing";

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
  assert.equal(isDocsOnlyChange(change("README.md")), true);
});

test("ui is a whole word, and a TypeScript file is not UI by extension", () => {
  const build = areasFromChange(change("src/build/Guide.ts", "+ const guide = 1"));
  assert.equal(build.has("ui"), false);
  const screen = areasFromChange(change("src/ui/Login.tsx"));
  assert.equal(screen.has("ui"), true);
});
