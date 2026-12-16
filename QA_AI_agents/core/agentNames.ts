import type { SourceName } from "../core/config";

/** Names for the four retrieval agents. The id stays jira, github, confluence, or xray. */
export const SOURCE_AGENT_NAMES: Record<SourceName, string> = {
  jira: "Jira Requirements Agent",
  github: "GitHub Engineering Agent",
  confluence: "Confluence Specification Agent",
  xray: "Xray Test Repository Agent",
};

/** Names for the agents that act on a ticket or a code change. */
export const AGENT_NAMES = {
  testCaseDesign: "Test Case Design Agent",
  regressionSelection: "Regression Selection Agent",
  defectLikelihood: "Defect Likelihood Agent",
  coveragePlanning: "Coverage Planning Agent",
  liveJira: "Live Jira Board",
  liveGithub: "Live GitHub Catalog",
} as const;
