import assert from "node:assert/strict";
import test from "node:test";
import { isGithubRepoListQuery } from "../core/routeQueries";

test("a pull request failure is not a repo list", () => {
  assert.equal(isGithubRepoListQuery("show my github PR test failures"), false);
  assert.equal(isGithubRepoListQuery("list my github automation repos"), true);
});
