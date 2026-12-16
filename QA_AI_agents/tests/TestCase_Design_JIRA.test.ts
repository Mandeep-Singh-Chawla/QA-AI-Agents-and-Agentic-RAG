import assert from "node:assert/strict";
import test from "node:test";
import { isSafeJiraIssueKey } from "../connectors/jira";
import { caseIsGrounded, extractJiraIssueKey } from "../core/testCaseGrounding";

test("a webhook key cannot leave the jira folder", () => {
  assert.equal(isSafeJiraIssueKey("SCRUM-8"), true);
  assert.equal(isSafeJiraIssueKey("../etc/passwd"), false);
  assert.equal(isSafeJiraIssueKey("SCRUM-8/../../x"), false);
  assert.equal(isSafeJiraIssueKey("UTF-8"), false);
});

test("encoding and hash tokens are not Jira keys", () => {
  assert.equal(extractJiraIssueKey("write tests for UTF-8 and SHA-256"), undefined);
  assert.equal(extractJiraIssueKey("test cases for SCRUM-8"), "SCRUM-8");
});

test("generic words do not ground a case", () => {
  const ticket = "Repeated failures lock the session after five attempts.";
  assert.equal(
    caseIsGrounded(ticket, "User password account", "login should fail"),
    false
  );
  assert.equal(
    caseIsGrounded(ticket, "Repeated failures lock the session", "session stays locked"),
    true
  );
});

test("a shorter word does not match inside a longer one", () => {
  const ticket = "The gate will block the request.";
  assert.equal(caseIsGrounded(ticket, "Session lock", "account stays locked"), false);
});

test("login words count when the ticket uses them", () => {
  const ticket = "Login rejects a wrong password and locks the account.";
  assert.equal(
    caseIsGrounded(ticket, "Wrong password", "account stays locked"),
    true
  );
});

test("a source ref must appear in the ticket", () => {
  const ticket = "Checkout applies one coupon.";
  assert.equal(
    caseIsGrounded(ticket, "Coupon applies once", "total stays unchanged", [
      "missing-rule",
    ]),
    false
  );
});
