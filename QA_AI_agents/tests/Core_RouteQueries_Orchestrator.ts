import assert from "node:assert/strict";
import test from "node:test";
import { isGithubRepoListQuery } from "../core/routeQueries";

test("a pull request failure is not a repo list", () => {
  assert.equal(isGithubRepoListQuery("show my github PR test failures"), false);
  assert.equal(isGithubRepoListQuery("github pull request diff"), false);
  assert.equal(isGithubRepoListQuery("list my github bugs"), false);
  assert.equal(isGithubRepoListQuery("list my repos"), false);
  assert.equal(isGithubRepoListQuery("list my github automation repos"), true);
  assert.equal(isGithubRepoListQuery("show my github repositories"), true);
  assert.equal(isGithubRepoListQuery("list all github repos"), true);
});
