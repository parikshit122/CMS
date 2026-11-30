import { existsSync, readFileSync } from "node:fs";
import {
  cert,
  getApps,
  initializeApp,
  type App,
  type ServiceAccount,
} from "firebase-admin/app";
import { getAuth, type Auth, type DecodedIdToken } from "firebase-admin/auth";

const firebaseConfig = JSON.parse(
  readFileSync(new URL("../../firebase-applet-config.json", import.meta.url), "utf8")
) as { projectId?: string };

const PRODUCTION_FIREBASE_PROJECT_ID = "complaint-management-sys-657a3";
export const RENDER_DEFAULT_SECRET_FILE_PATH = "/etc/secrets/firebase-service-account.json";

export interface LoadedServiceAccount {
  projectId: string;
  clientEmail: string;
  privateKey: string;
}

export type ServiceAccountSource =
  | "file"
  | "render-secret-file"
  | "env-json"
  | "env-fields"
  | "none";

export interface ServiceAccountLoadResult {
  serviceAccount: LoadedServiceAccount | null;
  source: ServiceAccountSource;
  filePath?: string;
  warning?: string;
}

export function parseServiceAccountObject(raw: unknown): LoadedServiceAccount | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;

  const projectId =
    typeof obj.project_id === "string"
      ? obj.project_id.trim()
      : typeof obj.projectId === "string"
        ? obj.projectId.trim()
        : "";
  const clientEmail =
    typeof obj.client_email === "string"
      ? obj.client_email.trim()
      : typeof obj.clientEmail === "string"
        ? obj.clientEmail.trim()
        : "";
  const rawPrivateKey =
    typeof obj.private_key === "string"
      ? obj.private_key
      : typeof obj.privateKey === "string"
        ? obj.privateKey
        : "";
  const privateKey = rawPrivateKey.replace(/\\n/g, "\n").trim();

  if (!projectId || !/^[a-z0-9-]+$/i.test(projectId)) return null;
  if (!clientEmail || !clientEmail.includes("@")) return null;
  if (!privateKey || !privateKey.includes("PRIVATE KEY")) return null;

  return { projectId, clientEmail, privateKey };
}

export function parseServiceAccountJsonString(rawText: string): LoadedServiceAccount | null {
  if (typeof rawText !== "string") return null;
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  const tryParse = (candidate: string): LoadedServiceAccount | null => {
    try {
      return parseServiceAccountObject(JSON.parse(candidate));
    } catch {
      return null;
    }
  };

  if (trimmed.startsWith("{")) {
    return tryParse(trimmed);
  }

  try {
    const decoded = Buffer.from(trimmed, "base64").toString("utf8").trim();
    if (decoded.startsWith("{")) {
      return tryParse(decoded);
    }
  } catch {
    return null;
  }

  return null;
}

function defaultReadTextFile(filePath: string): string | null {
  try {
    if (!existsSync(filePath)) return null;
    return readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

export function loadServiceAccountFromEnv(
  env: Record<string, string | undefined> = process.env,
  options: {
    readTextFile?: (filePath: string) => string | null;
    defaultSecretPaths?: string[];
  } = {}
): ServiceAccountLoadResult {
  const readTextFile = options.readTextFile || defaultReadTextFile;
  const defaultSecretPaths = options.defaultSecretPaths || [RENDER_DEFAULT_SECRET_FILE_PATH];
  const warnings: string[] = [];

  // 1. Explicit JSON key file path (recommended for Render Secret Files & local dev)
  const explicitFileCandidates = [
    { key: "FIREBASE_SERVICE_ACCOUNT_PATH", path: env.FIREBASE_SERVICE_ACCOUNT_PATH?.trim() },
    { key: "GOOGLE_APPLICATION_CREDENTIALS", path: env.GOOGLE_APPLICATION_CREDENTIALS?.trim() },
  ];

  for (const candidate of explicitFileCandidates) {
    if (!candidate.path) continue;
    const rawText = readTextFile(candidate.path);
    if (!rawText) {
      warnings.push(`${candidate.key} points to an unreadable or missing file.`);
      continue;
    }
    const parsed = parseServiceAccountJsonString(rawText);
    if (!parsed) {
      warnings.push(`${candidate.key} does not contain a valid Firebase service account JSON.`);
      continue;
    }
    return {
      serviceAccount: parsed,
      source: "file",
      filePath: candidate.path,
    };
  }

  // 2. Inline JSON or base64-encoded JSON env var
  if (env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim()) {
    const parsed = parseServiceAccountJsonString(env.FIREBASE_SERVICE_ACCOUNT_JSON);
    if (parsed) {
      return {
        serviceAccount: parsed,
        source: "env-json",
      };
    }
    warnings.push("FIREBASE_SERVICE_ACCOUNT_JSON is set but could not be parsed as a service account.");
  }

  // 3. Individual service account env vars
  if (env.FIREBASE_CLIENT_EMAIL && env.FIREBASE_PRIVATE_KEY) {
    const parsed = parseServiceAccountObject({
      projectId: env.FIREBASE_PROJECT_ID || PRODUCTION_FIREBASE_PROJECT_ID,
      clientEmail: env.FIREBASE_CLIENT_EMAIL,
      privateKey: env.FIREBASE_PRIVATE_KEY,
    });
    if (parsed) {
      return {
        serviceAccount: parsed,
        source: "env-fields",
      };
    }
    warnings.push("FIREBASE_CLIENT_EMAIL / FIREBASE_PRIVATE_KEY are set but invalid.");
  }

  // 4. Render Secret File default mount path (auto-detected if uploaded without env var)
  for (const secretPath of defaultSecretPaths) {
    const rawText = readTextFile(secretPath);
    if (!rawText) continue;
    const parsed = parseServiceAccountJsonString(rawText);
    if (parsed) {
      return {
        serviceAccount: parsed,
        source: "render-secret-file",
        filePath: secretPath,
      };
    }
    warnings.push(`Secret file at ${secretPath} is not a valid Firebase service account JSON.`);
  }

  return {
    serviceAccount: null,
    source: "none",
    warning: warnings.length > 0 ? warnings.join(" ") : undefined,
  };
}

/**
 * Returns true only when running inside a GCP runtime that provides a metadata server
 * for Application Default Credentials (never true on Render).
 */
export function canUseMetadataCredentials(
  env: Record<string, string | undefined> = process.env
): boolean {
  if (env.RENDER === "true" || Boolean(env.RENDER_SERVICE_ID)) {
    return false;
  }
  return Boolean(
    env.K_SERVICE ||
      env.GCE_METADATA_HOST ||
      env.GOOGLE_CLOUD_PROJECT ||
      env.GCP_PROJECT
  );
}

export function resolveAllowedFirebaseProjectIds(
  env: Record<string, string | undefined> = process.env,
  fallbackProjectId: string | undefined = firebaseConfig.projectId,
  serviceAccountProjectId?: string
): string[] {
  const candidates = [
    env.FIREBASE_PROJECT_ID,
    serviceAccountProjectId,
    ...(env.FIREBASE_ALLOWED_PROJECT_IDS || "").split(","),
    env.VITE_FIREBASE_PROJECT_ID,
    fallbackProjectId,
    PRODUCTION_FIREBASE_PROJECT_ID,
  ];

  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of candidates) {
    const cleaned = String(raw || "").trim();
    if (!cleaned || !/^[a-z0-9-]+$/i.test(cleaned)) continue;
    if (!seen.has(cleaned)) {
      seen.add(cleaned);
      result.push(cleaned);
    }
  }
  return result;
}

export function extractUnverifiedJwtAudience(idToken: string): string | null {
  if (typeof idToken !== "string") return null;
  const parts = idToken.split(".");
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const payloadJson = Buffer.from(parts[1], "base64url").toString("utf8");
    const payload = JSON.parse(payloadJson) as { aud?: unknown };
    return typeof payload.aud === "string" && payload.aud.trim()
      ? payload.aud.trim()
      : null;
  } catch {
    return null;
  }
}

const credentialLoadResult = loadServiceAccountFromEnv();
const loadedServiceAccount = credentialLoadResult.serviceAccount;

if (loadedServiceAccount) {
  console.log(
    `[FirebaseAdmin] Initialized with service account credentials (source: ${credentialLoadResult.source}, project: ${loadedServiceAccount.projectId})`
  );
} else if (credentialLoadResult.warning) {
  console.warn(`[FirebaseAdmin] ${credentialLoadResult.warning}`);
}

const allowedProjectIds = resolveAllowedFirebaseProjectIds(
  process.env,
  firebaseConfig.projectId,
  loadedServiceAccount?.projectId
);
const primaryProjectId = allowedProjectIds[0] || firebaseConfig.projectId || "";
const authInstances = new Map<string, Auth>();

function getOrCreateAuthForProject(projectId: string): Auth {
  const cached = authInstances.get(projectId);
  if (cached) return cached;

  const appName = projectId === primaryProjectId ? "[DEFAULT]" : `firebase-auth-${projectId}`;
  const existingApp: App | undefined = getApps().find((a) => a.name === appName);

  const useServiceAccount = Boolean(
    loadedServiceAccount && loadedServiceAccount.projectId === projectId
  );
  const appOptions =
    useServiceAccount && loadedServiceAccount
      ? { projectId, credential: cert(loadedServiceAccount as ServiceAccount) }
      : { projectId };

  const app =
    existingApp ||
    (appName === "[DEFAULT]"
      ? initializeApp(appOptions)
      : initializeApp(appOptions, appName));

  const auth = getAuth(app);
  authInstances.set(projectId, auth);
  return auth;
}

// Eagerly initialize the primary allowlisted Firebase Auth instance
const primaryAuth = primaryProjectId ? getOrCreateAuthForProject(primaryProjectId) : getAuth();

export function selectAllowlistedProjectId(
  idToken: string,
  allowlist: string[] = allowedProjectIds
): string | null {
  const aud = extractUnverifiedJwtAudience(idToken);
  if (aud && allowlist.includes(aud)) {
    return aud;
  }
  return allowlist[0] || null;
}

export const adminAuth = {
  hasAdminCredentials(projectId?: string): boolean {
    const targetProjectId = projectId || loadedServiceAccount?.projectId || primaryProjectId;
    if (loadedServiceAccount && loadedServiceAccount.projectId === targetProjectId) {
      return true;
    }
    return canUseMetadataCredentials();
  },

  async verifyIdToken(idToken: string, checkRevoked?: boolean): Promise<DecodedIdToken> {
    const targetProjectId = selectAllowlistedProjectId(idToken);
    const verifier = targetProjectId
      ? getOrCreateAuthForProject(targetProjectId)
      : primaryAuth;
    return verifier.verifyIdToken(idToken, checkRevoked);
  },

  async getUser(uid: string, projectId?: string) {
    const targetProjectId =
      projectId && allowedProjectIds.includes(projectId)
        ? projectId
        : loadedServiceAccount?.projectId || primaryProjectId;

    if (loadedServiceAccount && loadedServiceAccount.projectId === targetProjectId) {
      return getOrCreateAuthForProject(targetProjectId).getUser(uid);
    }

    if (loadedServiceAccount && !projectId) {
      return getOrCreateAuthForProject(loadedServiceAccount.projectId).getUser(uid);
    }

    if (canUseMetadataCredentials()) {
      return getOrCreateAuthForProject(targetProjectId).getUser(uid);
    }

    const err = new Error(
      `Firebase Admin service account credentials are not configured for project "${targetProjectId}". Upload the JSON key file as a Render Secret File at ${RENDER_DEFAULT_SECRET_FILE_PATH} and set FIREBASE_SERVICE_ACCOUNT_PATH.`
    ) as Error & { code?: string };
    err.code = "auth/missing-admin-credentials";
    throw err;
  },
};
