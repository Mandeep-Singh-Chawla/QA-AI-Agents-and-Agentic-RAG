import assert from "node:assert/strict";
import test from "node:test";
import type { HistoricDefect } from "../connectors/defects";
import { scoreAreaPredictions } from "../agents/Predictive_Defect_Analysis";

const NOW = Date.parse("2026-12-16T00:00:00Z");

function defect(
  partial: Partial<HistoricDefect> & Pick<HistoricDefect, "key" | "areas">
): HistoricDefect {
  return {
    summary: partial.key,
    severity: "Medium",
    status: "Done",
    source: "local",
    ...partial,
  };
}

test("a touched area with repeated severe defects is High", () => {
  const { predictions } = scoreAreaPredictions({
    now: NOW,
    touched: new Set(["auth"]),
    defects: [
      defect({
        key: "DEF-1",
        areas: ["auth"],
        severity: "Critical",
        created: "2026-11-01T00:00:00Z",
      }),
      defect({
        key: "DEF-2",
        areas: ["auth"],
        severity: "High",
        created: "2026-10-01T00:00:00Z",
      }),
      defect({
        key: "DEF-3",
        areas: ["auth"],
        severity: "Medium",
        created: "2025-01-01T00:00:00Z",
      }),
    ],
  });

  assert.equal(predictions.length, 1);
  assert.equal(predictions[0]?.area, "auth");
  assert.equal(predictions[0]?.likelihood, "High");
  assert.equal(predictions[0]?.recentDefectCount, 2);
  assert.match(predictions[0]?.reason ?? "", /this diff touches it/);
});

test("a touched area with no history stays Low", () => {
  const { predictions, unchangedHotspots } = scoreAreaPredictions({
    now: NOW,
    touched: new Set(["ui"]),
    defects: [
      defect({ key: "DEF-9", areas: ["payment"], severity: "High" }),
    ],
  });

  assert.equal(predictions[0]?.likelihood, "Low");
  assert.equal(predictions[0]?.defectCount, 0);
  assert.equal(unchangedHotspots[0]?.area, "payment");
  assert.equal(unchangedHotspots[0]?.inThisChange, false);
  assert.match(unchangedHotspots[0]?.reason ?? "", /not a prediction/);
});

test("many Low defects do not become High", () => {
  const defects = Array.from({ length: 12 }, (_, i) =>
    defect({ key: `DEF-${i}`, areas: ["docs"], severity: "Low" })
  );
  const { predictions } = scoreAreaPredictions({
    now: NOW,
    touched: new Set(["docs"]),
    defects,
  });
  assert.notEqual(predictions[0]?.likelihood, "High");
});

test("missing dates do not add a recency boost", () => {
  const { predictions } = scoreAreaPredictions({
    now: NOW,
    touched: new Set(["api"]),
    defects: [
      defect({ key: "DEF-4", areas: ["api"], severity: "Low" }),
    ],
  });

  assert.equal(predictions[0]?.recentDefectCount, 0);
  assert.equal(predictions[0]?.likelihood, "Low");
  assert.match(predictions[0]?.reason ?? "", /recency was not added/);
});
