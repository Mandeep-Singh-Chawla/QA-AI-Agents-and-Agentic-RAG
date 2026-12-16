/** True when the user wants the GitHub repo list, not a pull request or a failure. */
export function isGithubRepoListQuery(query: string): boolean {
  const q = query.toLowerCase();
  if (/\b(pr|pull|diff|commit|failure|failing|defect|bug)\b/.test(q)) return false;
  const mentionsGithub = /\bgithub\b/.test(q);
  const mentionsRepos = /\brepos?\b|\brepositor(y|ies)\b/.test(q);
  const wantsList = /\b(list|share|show|my|all|automation|framework)\b/.test(q);
  return mentionsGithub && mentionsRepos && wantsList;
}
