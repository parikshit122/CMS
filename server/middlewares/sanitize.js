const isDev = process.env.NODE_ENV !== "production";

// ── Request hardening ─────────────────────────────────────
// This app uses PostgreSQL via Drizzle with fully parameterized queries, so
// SQL/NoSQL operator injection is prevented at the query layer. This
// middleware only strips operator-style keys ("$gt", "a.b", "$where") that
// have no legitimate use in our API payloads.
//
// String VALUES are preserved verbatim. The previous implementation removed
// every "<" and ">" character, which silently corrupted legitimate user
// content (e.g. "temperature above 40, x < y", code snippets, URLs).
// Output encoding (React escaping, escapeHtml in email templates) is the
// correct place to neutralize markup.

// ── Sanitize a single value ───────────────────────────────
const sanitizeValue = (value) => {
  if (value === null || value === undefined) return value;

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item));
  }

  if (typeof value === "object") {
    return sanitizeObject(value);
  }

  return value;
};

// ── Sanitize an object — drop operator-injection keys ─────
const sanitizeObject = (obj) => {
  if (!obj || typeof obj !== "object") return obj;

  const clean = {};

  for (const key of Object.keys(obj)) {
    // Block NoSQL/operator style keys ($where, $gt, ...) and dot-notation
    // traversal keys (user.role). Dropping (rather than renaming) avoids
    // silently turning attacker input into plausible-looking fields.
    if (key.startsWith("$") || key.includes(".")) {
      if (isDev) {
        console.warn(`[sanitize] Suspicious key dropped: "${key}"`);
      }
      continue;
    }
    clean[key] = sanitizeValue(obj[key]);
  }

  return clean;
};

// ── Express 5 safe in-place sanitization for getter-only req.query ──
const sanitizeInPlace = (target) => {
  if (!target || typeof target !== "object") return;
  const cleaned = sanitizeObject(target);
  for (const key of Object.keys(target)) {
    delete target[key];
  }
  for (const [key, value] of Object.entries(cleaned)) {
    target[key] = value;
  }
};

// ── Express middleware ────────────────────────────────────
const requestSanitize = (req, res, next) => {
  try {
    if (req.body && typeof req.body === "object") {
      req.body = sanitizeObject(req.body);
    }

    if (req.params && typeof req.params === "object") {
      sanitizeInPlace(req.params);
    }

    if (req.query && typeof req.query === "object") {
      sanitizeInPlace(req.query);
    }
  } catch (err) {
    // Never crash the app due to sanitization error
    if (isDev) {
      console.error("[sanitize] Error during sanitization:", err.message);
    }
  } finally {
    next();
  }
};

requestSanitize.sanitizeValue = sanitizeValue;
requestSanitize.sanitizeObject = sanitizeObject;
requestSanitize.sanitizeInPlace = sanitizeInPlace;

// Backwards-compatible alias (older imports referenced `mongoSanitize`).
requestSanitize.mongoSanitize = requestSanitize;

module.exports = requestSanitize;
