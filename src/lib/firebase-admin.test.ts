import test from "node:test";
import assert from "node:assert/strict";
import {
  resolveAllowedFirebaseProjectIds,
  extractUnverifiedJwtAudience,
  selectAllowlistedProjectId,
} from "./firebase-admin.ts";

function makeFakeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${header}.${body}.signature`;
}

test("resolveAllowedFirebaseProjectIds deduplicates and validates allowlist entries", () => {
  const ids = resolveAllowedFirebaseProjectIds(
    {
      FIREBASE_PROJECT_ID: "complaint-management-sys-657a3",
      FIREBASE_ALLOWED_PROJECT_IDS: "custom-proj-1, bad project!, complaint-management-sys-657a3",
    },
    "strange-radar-1xhgq"
  );

  assert.deepEqual(ids, [
    "complaint-management-sys-657a3",
    "custom-proj-1",
    "strange-radar-1xhgq",
  ]);
});

test("extractUnverifiedJwtAudience parses aud claim safely and rejects malformed tokens", () => {
  const jwt = makeFakeJwt({ aud: "complaint-management-sys-657a3" });
  assert.equal(extractUnverifiedJwtAudience(jwt), "complaint-management-sys-657a3");
  assert.equal(extractUnverifiedJwtAudience("not-a-jwt"), null);
  assert.equal(extractUnverifiedJwtAudience("a.!!!.c"), null);
  assert.equal(extractUnverifiedJwtAudience(makeFakeJwt({ aud: 12345 })), null);
});

test("selectAllowlistedProjectId matches allowlisted audiences and never selects untrusted projects", () => {
  const allowlist = ["strange-radar-1xhgq", "complaint-management-sys-657a3"];

  const vercelToken = makeFakeJwt({ aud: "complaint-management-sys-657a3" });
  assert.equal(
    selectAllowlistedProjectId(vercelToken, allowlist),
    "complaint-management-sys-657a3"
  );

  const previewToken = makeFakeJwt({ aud: "strange-radar-1xhgq" });
  assert.equal(
    selectAllowlistedProjectId(previewToken, allowlist),
    "strange-radar-1xhgq"
  );

  const attackerToken = makeFakeJwt({ aud: "attacker-firebase-project" });
  assert.equal(
    selectAllowlistedProjectId(attackerToken, allowlist),
    "strange-radar-1xhgq"
  );
});
