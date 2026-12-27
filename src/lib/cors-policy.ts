export interface CorsCheckOptions {
  requestHost?: string | string[] | null;
  configuredOrigins?: string[];
}

export function parseConfiguredOrigins(
  env: Record<string, string | undefined> = process.env
): string[] {
  return [
    ...(env.CORS_ORIGIN || "http://localhost:3000,http://localhost:5173").split(","),
    env.FRONTEND_URL || "",
    env.RENDER_EXTERNAL_URL || "",
    env.APP_URL || "",
  ]
    .map((o) => o.trim().replace(/\/+$/, ""))
    .filter(Boolean);
}

const PRIVATE_LAN_RE =
  /^(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3})$/;

// NOTE: Shared hosting suffixes (*.vercel.app, *.onrender.com, ...) are
// deliberately NOT trusted here. CORS is credentialed (credentials: true),
// so wildcard platform domains would let any tenant on those platforms make
// credentialed cross-origin requests. Production origins must be listed
// explicitly via CORS_ORIGIN / FRONTEND_URL / APP_URL.

function extractFirstHost(raw?: string | string[] | null): string {
  if (!raw) return "";
  const first = Array.isArray(raw) ? raw[0] : raw;
  return String(first || "")
    .split(",")[0]
    .trim()
    .toLowerCase();
}

function normalizeHostPort(host: string, protocol: string): string {
  const lower = host.toLowerCase();
  if (protocol === "https:" && lower.endsWith(":443")) {
    return lower.slice(0, -4);
  }
  if (protocol === "http:" && lower.endsWith(":80")) {
    return lower.slice(0, -3);
  }
  return lower;
}

export function isOriginAllowed(
  origin: string | undefined | null,
  options: CorsCheckOptions = {}
): boolean {
  if (!origin) return true;

  const trimmedOrigin = origin.trim().replace(/\/+$/, "");
  if (!trimmedOrigin) return true;

  const configured = options.configuredOrigins || [];
  // A "*" entry is intentionally not honored: combined with credentialed
  // CORS it would reflect any origin. List exact origins instead.
  if (configured.includes(trimmedOrigin)) {
    return true;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmedOrigin);
  } catch {
    return false;
  }

  const originHost = normalizeHostPort(parsed.host, parsed.protocol);
  const requestHostRaw = extractFirstHost(options.requestHost);
  if (requestHostRaw) {
    const normalizedReqHost = normalizeHostPort(requestHostRaw, parsed.protocol);
    if (originHost === normalizedReqHost) {
      return true;
    }
  }

  const hostname = parsed.hostname.toLowerCase();

  // Local development convenience only — never trust loopback/LAN origins in
  // production, where any device on the same network could otherwise make
  // credentialed requests.
  const isProduction = process.env.NODE_ENV === "production";
  if (
    !isProduction &&
    (hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      hostname === "::1" ||
      hostname === "[::1]" ||
      PRIVATE_LAN_RE.test(hostname))
  ) {
    return true;
  }

  return false;
}
