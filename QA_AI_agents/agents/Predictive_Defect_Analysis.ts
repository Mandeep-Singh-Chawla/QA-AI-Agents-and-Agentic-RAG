/**
 * Predictive_Defect_Analysis — High, Medium, or Low by area from past defects and this diff.
 *
 * Heuristic only: past bugs in an area, their severity, how recent they are,
 * and whether this diff touches that area. It does not name a future bug
 * and it does not return a probability.
 */
import { DEV_REPO } from "../core/config";
import type { HistoricDefect } from "../connectors/defects";
import {
  loadDefectRiskProfile,
  syncDefectsToDocs,
} from "../connectors/defects";
import {
  fetchDevChangeSet,
  syncDevChangeToDocs,
  type DevChangeSet,
} from "../connectors/githubChange";
import {
  areasFromChange,
  isDocsOnlyChange,
} from "./Risk_Based_Testing";

export type DefectLikelihood = "High" | "Medium" | "Low";

export type AreaDefectPrediction = {
  area: string;
  likelihood: DefectLikelihood;
  /** Explainable points, not a probability. */
  score: number;
  defectCount: number;
  recentDefectCount: number;
  inThisChange: boolean;
  relatedDefects: string[];
  reason: string;
};

export type PredictDefectsResult = {
  ok: boolean;
  message: string;
  devRepo: string;
  changeRef: string;
  changeUrl: string;
  docsOnly: boolean;
  /** Areas this diff touches. */
  predictions: AreaDefectPrediction[];
  /** Past hotspots this diff does not touch. Not a prediction for this change. */
  unchangedHotspots: AreaDefectPrediction[];
  notes: string[];
};

const RECENT_MS = 90 * 24 * 60 * 60 * 1000;

function severityPoints(severity: HistoricDefect["severity"]): number {
  switch (severity) {
    case "Critical":
      return 5;
    case "High":
      return 3;
    case "Medium":
      return 2;
    default:
      return 1;
  }
}

function isRecent(created: string | undefined, now: number): boolean {
  if (!created) return false;
  const t = Date.parse(created);
  if (Number.isNaN(t)) return false;
  return now - t <= RECENT_MS && now - t >= 0;
}

function likelihoodFor(score: number, defects: HistoricDefect[]): DefectLikelihood {
  if (defects.length === 0) return "Low";
  const severe = defects.some(
    (d) => d.severity === "Critical" || d.severity === "High"
  );
  if (score >= 10 && severe) return "High";
  if (score >= 5) return "Medium";
  return "Low";
}

export function scoreAreaPredictions(input: {
  defects: HistoricDefect[];
  touched: Set<string>;
  now?: number;
}): { predictions: AreaDefectPrediction[]; unchangedHotspots: AreaDefectPrediction[] } {
  const now = input.now ?? Date.now();
  const byArea = new Map<string, HistoricDefect[]>();
  for (const defect of input.defects) {
    for (const area of defect.areas) {
      const list = byArea.get(area) ?? [];
      list.push(defect);
      byArea.set(area, list);
    }
  }

  const areas = new Set<string>([...byArea.keys(), ...input.touched]);
  const predictions: AreaDefectPrediction[] = [];
  const unchangedHotspots: AreaDefectPrediction[] = [];

  for (const area of areas) {
    const defects = byArea.get(area) ?? [];
    const inThisChange = input.touched.has(area);
    if (!inThisChange && defects.length === 0) continue;

    const dated = defects.filter((d) => d.created);
    const recent = defects.filter((d) => isRecent(d.created, now));
    const severity = defects.reduce((n, d) => n + severityPoints(d.severity), 0);
    const repeat = defects.length >= 3 ? 4 : defects.length >= 2 ? 2 : 0;
    const recency = recent.length > 0 ? 3 : 0;
    const score = defects.length === 0 ? 0 : severity + repeat + recency;
    const likelihood = likelihoodFor(score, defects);
    const related = defects.slice(0, 5).map((d) => d.key);

    let reason: string;
    if (!inThisChange) {
      reason = `${area} has ${defects.length} past defect(s) and is not in this diff, so it is not a prediction for this change.`;
    } else if (defects.length === 0) {
      reason = `This diff touches ${area} and there is no past defect in that area.`;
    } else {
      const recencyNote =
        dated.length === 0
          ? "No defect date was available, so recency was not added."
          : recent.length > 0
            ? `${recent.length} created in the last 90 days.`
            : "None of the dated defects were created in the last 90 days.";
      reason =
        `${area} is ${likelihood} because this diff touches it, ` +
        `${defects.length} past defect(s) (${related.join(", ")}), ` +
        `severity weight ${severity}. ${recencyNote}`;
    }

    const row: AreaDefectPrediction = {
      area,
      likelihood,
      score,
      defectCount: defects.length,
      recentDefectCount: recent.length,
      inThisChange,
      relatedDefects: related,
      reason,
    };
    if (inThisChange) predictions.push(row);
    else unchangedHotspots.push(row);
  }

  const rank = (a: AreaDefectPrediction, b: AreaDefectPrediction) =>
    b.score - a.score || a.area.localeCompare(b.area);
  predictions.sort(rank);
  unchangedHotspots.sort(rank);
  return { predictions, unchangedHotspots };
}

export async function predictDefects(opts?: {
  prOrUrl?: string;
  syncDocs?: boolean;
}): Promise<PredictDefectsResult> {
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
      docsOnly: false,
      predictions: [],
      unchangedHotspots: [],
      notes: [
        "Could not load the dev diff from GitHub.",
        "Set GITHUB_TOKEN in .env, or retry without a PR URL if a cached change exists.",
      ],
    };
  }

  if (opts?.syncDocs !== false) {
    await syncDevChangeToDocs(opts?.prOrUrl);
    await syncDefectsToDocs();
  }

  return predictFromChange(change, await loadDefectRiskProfile());
}

export function predictFromChange(
  change: DevChangeSet,
  profile: { defects: HistoricDefect[]; message: string }
): PredictDefectsResult {
  const docsOnly = isDocsOnlyChange(change);
  const touched = docsOnly ? new Set<string>(["docs"]) : areasFromChange(change);
  const scored = scoreAreaPredictions({
    defects: profile.defects,
    touched,
  });

  const notes = [
    profile.message,
    "Likelihood is a heuristic from past defects and this diff. It does not name a future bug.",
  ];
  if (docsOnly) {
    notes.push(
      "This change is docs or version metadata only, so runtime areas are not treated as touched."
    );
  }
  if (change.filesTruncated) {
    notes.push(
      `Only ${change.files.length} changed files were loaded. Areas outside that list were not scored.`
    );
  }
  if (scored.predictions.every((p) => p.recentDefectCount === 0)) {
    notes.push(
      "Recency raises a score only when a defect has an updated date inside 90 days."
    );
  }

  return {
    ok: true,
    message: `Predicted defect likelihood for ${change.repo} ${change.refLabel}`,
    devRepo: change.repo,
    changeRef: change.refLabel,
    changeUrl: change.htmlUrl,
    docsOnly,
    predictions: scored.predictions,
    unchangedHotspots: scored.unchangedHotspots,
    notes,
  };
}
