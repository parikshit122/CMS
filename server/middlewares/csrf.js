const {
  isOriginAllowed,
  parseConfiguredOrigins,
} = require("../../src/lib/cors-policy.ts");

const configuredOrigins = parseConfiguredOrigins(process.env);

// ── CSRF protection ───────────────────────────────────────
// The API primarily uses Bearer-token auth (not ambient cookie auth), and
// the only cookie credential is the httpOnly refresh token. For every
// state-changing request that carries an Origin header, require it to be
// same-origin or explicitly configured — the same allowlist used for CORS.
// Requests without an Origin header come from non-browser clients, which
// cannot be forged cross-site by a browser, so they are allowed through.
const csrfProtection = (req, res, next) => {
  const method = String(req.method || "GET").toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return next();
  }

  const origin = req.headers.origin;
  if (!origin) return next();

  const requestHost = req.headers.host || req.headers["x-forwarded-host"];
  if (isOriginAllowed(origin, { requestHost, configuredOrigins })) {
    return next();
  }

  return res.status(403).json({
    success: false,
    message: "Cross-site request blocked.",
  });
};

module.exports = { csrfProtection };
