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

test("defects without a key stay unique across files", () => {
  const text = "## Login failed\n- Severity: High\n";
  const first = parseLocalDefectMarkdown(text, "/tmp/auth-bugs.md");
  const second = parseLocalDefectMarkdown(text, "/tmp/payment-bugs.md");
  assert.equal(first[0]?.key, "LOCAL-authbugs-1");
  assert.equal(second[0]?.key, "LOCAL-paymentbugs-1");
  assert.notEqual(first[0]?.key, second[0]?.key);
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
