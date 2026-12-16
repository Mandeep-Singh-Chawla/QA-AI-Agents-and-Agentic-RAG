import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { parseLocalDefectMarkdown, severityFromText } from "../connectors/defects";

test("severity line is read as written", () => {
  assert.equal(severityFromText("Severity: Low"), "Low");
  assert.equal(severityFromText("Severity: High"), "High");
  assert.equal(severityFromText("Severity: Medium"), "Medium");
  assert.equal(severityFromText("Severity: Critical"), "Critical");
  assert.equal(severityFromText("the word severity appears"), "Medium");
});

test("seed defect file keeps High and Medium", () => {
  const file = path.join(
    process.cwd(),
    "qa-docs/jira/defects/prod-defect-history.md"
  );
  const text = fs.readFileSync(file, "utf8");
  const defects = parseLocalDefectMarkdown(text, file);
  const byKey = new Map(defects.map((d) => [d.key, d.severity]));
  assert.equal(byKey.get("DEF-101"), "Critical");
  assert.equal(byKey.get("DEF-102"), "High");
  assert.equal(byKey.get("DEF-104"), "Medium");
  assert.equal(byKey.get("DEF-108"), "Low");
});
