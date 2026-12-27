const crypto = require("crypto");
const jwt = require("jsonwebtoken");

// Development-only fallbacks. In production the secrets MUST come from the
// environment — a per-process random fallback silently invalidates every
// session on restart and differs across replicas.
const fallbackJwtSecret = crypto.randomBytes(32).toString("hex");
const fallbackJwtRefreshSecret = crypto.randomBytes(32).toString("hex");

const assertUsableInProduction = (name) => {
  if (process.env.NODE_ENV === "production") {
    throw new Error(
      `${name} environment variable is required in production. Set a long random ${name} (>= 32 characters) in your deployment secrets.`
    );
  }
};

const getJwtSecret = () => {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
  assertUsableInProduction("JWT_SECRET");
  return fallbackJwtSecret;
};

const getJwtRefreshSecret = () => {
  if (process.env.JWT_REFRESH_SECRET) return process.env.JWT_REFRESH_SECRET;
  assertUsableInProduction("JWT_REFRESH_SECRET");
  return fallbackJwtRefreshSecret;
};

if (!process.env.JWT_SECRET || !process.env.JWT_REFRESH_SECRET) {
  console.warn(
    "[auth] JWT_SECRET/JWT_REFRESH_SECRET not set — using ephemeral per-process secrets (dev only). Sessions will not survive a restart."
  );
}

const generateAccessToken = (userId) => {
  if (!userId) throw new Error("userId is required");
  return jwt.sign(
    { id: userId },
    getJwtSecret(),
    { expiresIn: "15m" }
  );
};

// ── Refresh Token — longer lived ─────────────────────────
const generateRefreshToken = (userId) => {
  if (!userId) throw new Error("userId is required");
  return jwt.sign(
    { id: userId },
    getJwtRefreshSecret(),
    { expiresIn: "7d" }
  );
};

module.exports = {
  generateAccessToken,
  generateRefreshToken,
  getJwtSecret,
  getJwtRefreshSecret,
};
