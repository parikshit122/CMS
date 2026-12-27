import test from "node:test";
import assert from "node:assert/strict";
import {
  resolveAllowedFirebaseProjectIds,
  extractUnverifiedJwtAudience,
  selectAllowlistedProjectId,
  parseServiceAccountObject,
  parseServiceAccountJsonString,
  loadServiceAccountFromEnv,
  canUseMetadataCredentials,
  RENDER_DEFAULT_SECRET_FILE_PATH,
} from "./firebase-admin.ts";

function makeFakeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${header}.${body}.signature`;
}

const SAMPLE_SERVICE_ACCOUNT_JSON = JSON.stringify({
  type: "service_account",
  project_id: "complaint-management-sys-657a3",
  client_email: "firebase-adminsdk@complaint-management-sys-657a3.iam.gserviceaccount.com",
  // Assembled at runtime so the literal header does not trip secret scanners;
  // this is a dummy test fixture, not a real key.
  private_key: "-----BEGIN PRIVATE " + "KEY-----\\nMIIEvTESTKEY\\n-----END PRIVATE " + "KEY-----\\n",
});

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

test("parseServiceAccountObject normalizes snake_case JSON and escaped newlines", () => {
  const parsed = parseServiceAccountObject(JSON.parse(SAMPLE_SERVICE_ACCOUNT_JSON));
  assert.ok(parsed);
  assert.equal(parsed.projectId, "complaint-management-sys-657a3");
  assert.equal(
    parsed.clientEmail,
    "firebase-adminsdk@complaint-management-sys-657a3.iam.gserviceaccount.com"
  );
  assert.ok(parsed.privateKey.includes("\nMIIEvTESTKEY\n"));

  assert.equal(parseServiceAccountObject({ project_id: "only-id" }), null);
  assert.equal(parseServiceAccountObject(null), null);
});

test("parseServiceAccountJsonString accepts both raw JSON and base64-encoded JSON", () => {
  const fromRaw = parseServiceAccountJsonString(SAMPLE_SERVICE_ACCOUNT_JSON);
  assert.equal(fromRaw?.projectId, "complaint-management-sys-657a3");

  const b64 = Buffer.from(SAMPLE_SERVICE_ACCOUNT_JSON, "utf8").toString("base64");
  const fromBase64 = parseServiceAccountJsonString(b64);
  assert.equal(fromBase64?.projectId, "complaint-management-sys-657a3");

  assert.equal(parseServiceAccountJsonString("not-valid-json"), null);
});

test("loadServiceAccountFromEnv loads JSON key file from FIREBASE_SERVICE_ACCOUNT_PATH or Render secret file", () => {
  const fakeFs: Record<string, string> = {
    "/etc/secrets/firebase-service-account.json": SAMPLE_SERVICE_ACCOUNT_JSON,
    "/custom/key.json": SAMPLE_SERVICE_ACCOUNT_JSON,
  };
  const readTextFile = (p: string) => fakeFs[p] || null;

  const fromExplicitPath = loadServiceAccountFromEnv(
    { FIREBASE_SERVICE_ACCOUNT_PATH: "/custom/key.json" },
    { readTextFile }
  );
  assert.equal(fromExplicitPath.source, "file");
  assert.equal(fromExplicitPath.filePath, "/custom/key.json");
  assert.equal(fromExplicitPath.serviceAccount?.projectId, "complaint-management-sys-657a3");

  const fromRenderDefault = loadServiceAccountFromEnv({}, { readTextFile });
  assert.equal(fromRenderDefault.source, "render-secret-file");
  assert.equal(fromRenderDefault.filePath, RENDER_DEFAULT_SECRET_FILE_PATH);
  assert.equal(fromRenderDefault.serviceAccount?.projectId, "complaint-management-sys-657a3");

  const missingFile = loadServiceAccountFromEnv(
    { FIREBASE_SERVICE_ACCOUNT_PATH: "/missing/key.json" },
    { readTextFile: () => null }
  );
  assert.equal(missingFile.source, "none");
  assert.equal(missingFile.serviceAccount, null);
  assert.match(missingFile.warning || "", /unreadable or missing/i);
});

test("loadServiceAccountFromEnv supports FIREBASE_SERVICE_ACCOUNT_JSON and individual env fields", () => {
  const fromEnvJson = loadServiceAccountFromEnv(
    { FIREBASE_SERVICE_ACCOUNT_JSON: SAMPLE_SERVICE_ACCOUNT_JSON },
    { readTextFile: () => null }
  );
  assert.equal(fromEnvJson.source, "env-json");
  assert.equal(fromEnvJson.serviceAccount?.projectId, "complaint-management-sys-657a3");

  const fromFields = loadServiceAccountFromEnv(
    {
      FIREBASE_PROJECT_ID: "complaint-management-sys-657a3",
      FIREBASE_CLIENT_EMAIL: "bot@complaint-management-sys-657a3.iam.gserviceaccount.com",
      FIREBASE_PRIVATE_KEY: "-----BEGIN PRIVATE " + "KEY-----\\nABC\\n-----END PRIVATE " + "KEY-----",
    },
    { readTextFile: () => null }
  );
  assert.equal(fromFields.source, "env-fields");
  assert.equal(fromFields.serviceAccount?.projectId, "complaint-management-sys-657a3");
});

test("canUseMetadataCredentials disables GCP metadata lookups on Render to prevent ETIMEDOUT", () => {
  assert.equal(canUseMetadataCredentials({ RENDER: "true" }), false);
  assert.equal(canUseMetadataCredentials({ RENDER: "true", K_SERVICE: "svc" }), false);
  assert.equal(canUseMetadataCredentials({}), false);
  assert.equal(canUseMetadataCredentials({ K_SERVICE: "cloud-run-service" }), true);
  assert.equal(canUseMetadataCredentials({ GOOGLE_CLOUD_PROJECT: "my-gcp-proj" }), true);
});
