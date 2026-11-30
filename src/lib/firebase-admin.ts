import { readFileSync } from "node:fs";
import { initializeApp, getApps, type App } from "firebase-admin/app";
import { getAuth, type Auth, type DecodedIdToken } from "firebase-admin/auth";

const firebaseConfig = JSON.parse(
  readFileSync(new URL("../../firebase-applet-config.json", import.meta.url), "utf8")
) as { projectId?: string };

const PRODUCTION_FIREBASE_PROJECT_ID = "complaint-management-sys-657a3";

export function resolveAllowedFirebaseProjectIds(
  env: Record<string, string | undefined> = process.env,
  fallbackProjectId: string | undefined = firebaseConfig.projectId
): string[] {
  const candidates = [
    env.FIREBASE_PROJECT_ID,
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

const allowedProjectIds = resolveAllowedFirebaseProjectIds();
const primaryProjectId = allowedProjectIds[0] || firebaseConfig.projectId || "";
const authInstances = new Map<string, Auth>();

function getOrCreateAuthForProject(projectId: string): Auth {
  const cached = authInstances.get(projectId);
  if (cached) return cached;

  const appName = projectId === primaryProjectId ? "[DEFAULT]" : `firebase-auth-${projectId}`;
  const existingApp: App | undefined = getApps().find((a) => a.name === appName);
  const app =
    existingApp ||
    (appName === "[DEFAULT]"
      ? initializeApp({ projectId })
      : initializeApp({ projectId }, appName));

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
  async verifyIdToken(idToken: string, checkRevoked?: boolean): Promise<DecodedIdToken> {
    const targetProjectId = selectAllowlistedProjectId(idToken);
    const verifier = targetProjectId
      ? getOrCreateAuthForProject(targetProjectId)
      : primaryAuth;
    return verifier.verifyIdToken(idToken, checkRevoked);
  },

  async getUser(uid: string) {
    return primaryAuth.getUser(uid);
  },
};
