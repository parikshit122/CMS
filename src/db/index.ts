import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema.ts";

declare global {
  // eslint-disable-next-line no-var
  var _postgresPool: Pool | undefined;
}

const TRANSIENT_PG_CODES = new Set([
  "57P01", // admin_shutdown
  "57P02", // crash_shutdown
  "57P03", // cannot_connect_now (scale-to-zero wake)
  "08000", // connection_exception
  "08003", // connection_does_not_exist
  "08006", // connection_failure
  "ECONNRESET",
  "EPIPE",
  "ETIMEDOUT",
]);

export function isTransientIdleDisconnectError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: string; message?: string };
  if (e.code && TRANSIENT_PG_CODES.has(String(e.code))) return true;
  const msg = String(e.message || "");
  return (
    /Connection terminated unexpectedly/i.test(msg) ||
    /terminating connection due to administrator command/i.test(msg) ||
    /Client has encountered a connection error/i.test(msg) ||
    /ECONNRESET|EPIPE|ETIMEDOUT/i.test(msg)
  );
}

export function hasDatabaseConfig(
  env: Record<string, string | undefined> = process.env
): boolean {
  return Boolean(
    (env.DATABASE_URL && env.DATABASE_URL.trim()) ||
      (env.SQL_HOST && env.SQL_HOST.trim())
  );
}

export function buildPoolConfig(
  env: Record<string, string | undefined> = process.env
) {
  const base = {
    max: 10,
    idleTimeoutMillis: 15000,
    connectionTimeoutMillis: 15000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10000,
  };

  const sqlHost = env.SQL_HOST?.trim();
  if (sqlHost) {
    const isUnixSocket = sqlHost.startsWith("/");
    const isLoopback =
      sqlHost === "localhost" || sqlHost === "127.0.0.1" || sqlHost === "::1";
    const port = env.SQL_PORT ? Number(env.SQL_PORT) : undefined;
    const useSsl = !isUnixSocket && !isLoopback && env.SQL_SSL === "true";
    return {
      ...base,
      host: sqlHost,
      ...(port && Number.isFinite(port) ? { port } : {}),
      user: env.SQL_USER,
      password: env.SQL_PASSWORD,
      database: env.SQL_DB_NAME,
      ...(useSsl ? { ssl: { rejectUnauthorized: false } } : {}),
    };
  }

  const databaseUrl = env.DATABASE_URL?.trim();
  if (databaseUrl) {
    let isUnixSocket = /[?&]host=(?:\/|%2f)/i.test(databaseUrl);
    let isLocalOrInternal = isUnixSocket;
    let sslMode = "";
    try {
      const parsed = new URL(databaseUrl);
      const host = parsed.hostname.toLowerCase();
      const socketHost = parsed.searchParams.get("host") || "";
      isUnixSocket = isUnixSocket || !host || socketHost.startsWith("/");
      isLocalOrInternal =
        isUnixSocket ||
        host === "localhost" ||
        host === "127.0.0.1" ||
        host === "::1" ||
        !host.includes(".");
      sslMode = (parsed.searchParams.get("sslmode") || "").toLowerCase();
    } catch {
      // Keep safe defaults for non-standard connection strings (e.g., postgresql://u:p@/db?host=/cloudsql/...)
    }

    const sslExplicitlyRequired =
      !isUnixSocket &&
      (env.SQL_SSL === "true" ||
        sslMode === "require" ||
        sslMode === "verify-ca" ||
        sslMode === "verify-full");
    const sslExplicitlyDisabled =
      isUnixSocket || env.SQL_SSL === "false" || sslMode === "disable";

    const useSsl =
      sslExplicitlyRequired ||
      (!sslExplicitlyDisabled && !isLocalOrInternal);

    return {
      ...base,
      connectionString: databaseUrl,
      ...(useSsl ? { ssl: { rejectUnauthorized: false } } : {}),
    };
  }

  return base;
}

export const createPool = () => {
  if (!global._postgresPool) {
    global._postgresPool = new Pool(buildPoolConfig(process.env));

    global._postgresPool.on("error", (err) => {
      // Cloud SQL (scale-to-zero / proxy) routinely closes idle TCP sockets.
      // pg.Pool automatically removes the closed idle client and reconnects on the next query.
      if (isTransientIdleDisconnectError(err)) {
        return;
      }
      console.warn(
        "SQL pool client error (will reconnect on next query):",
        err instanceof Error ? err.message : String(err)
      );
    });
  }
  return global._postgresPool;
};

export const pool = createPool();
export const db = drizzle(pool, { schema });
