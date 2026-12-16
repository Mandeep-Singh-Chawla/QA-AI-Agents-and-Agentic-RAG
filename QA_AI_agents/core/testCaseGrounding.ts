const GROUNDING_STOP = new Set([
  "the",
  "a",
  "an",
  "and",
  "or",
  "to",
  "of",
  "in",
  "on",
  "for",
  "with",
  "is",
  "are",
  "be",
  "when",
  "given",
  "then",
  "user",
  "that",
  "this",
  "from",
  "not",
  "error",
  "valid",
  "invalid",
  "should",
  "test",
  "case",
  "system",
  "data",
  "field",
  "value",
  "click",
  "page",
  "button",
  "message",
  "success",
  "fail",
  "expected",
  "result",
]);

const NOT_JIRA_PROJECT = new Set([
  "UTF",
  "SHA",
  "ISO",
  "RFC",
  "AES",
  "MD",
  "CVE",
  "IEEE",
  "BASE",
]);

function significantTokens(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 3 && !GROUNDING_STOP.has(word));
}

/** Keep a case only when its title and expected result use words from the ticket. */
export function caseIsGrounded(
  markdown: string,
  title: string,
  expectedResult: string,
  sourceRefs: string[] = []
): boolean {
  const hay = markdown.toLowerCase();
  if (sourceRefs.length) {
    const refsOk = sourceRefs.every((ref) => hay.includes(ref.toLowerCase()));
    if (!refsOk) return false;
  }
  const tokens = significantTokens(`${title} ${expectedResult}`);
  if (tokens.length < 2) return false;
  const hits = tokens.filter((token) => new RegExp(`\\b${token}\\b`).test(hay)).length;
  return hits >= 2;
}

export function extractJiraIssueKey(query: string): string | undefined {
  for (const m of query.matchAll(/\b([A-Z][A-Z0-9]{1,9}-\d+)\b/gi)) {
    const key = m[1].toUpperCase();
    const project = key.slice(0, key.lastIndexOf("-"));
    if (NOT_JIRA_PROJECT.has(project)) continue;
    if (!/^[A-Z]{2,}/.test(project)) continue;
    return key;
  }
  return undefined;
}
