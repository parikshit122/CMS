import test from "node:test";
import assert from "node:assert/strict";
import { isOriginAllowed, parseConfiguredOrigins } from "./cors-policy";

test("isOriginAllowed permits missing origin, localhost, and LAN IPs", () => {
  assert.equal(isOriginAllowed(undefined), true);
  assert.equal(isOriginAllowed("http://localhost:3000"), true);
  assert.equal(isOriginAllowed("http://127.0.0.1:5173"), true);
  assert.equal(isOriginAllowed("http://192.168.1.42:3000"), true);
});

test("isOriginAllowed permits same-origin POST requests on any custom host", () => {
  assert.equal(
    isOriginAllowed("https://campus.mycollege.in", {
      requestHost: "campus.mycollege.in",
    }),
    true
  );
  assert.equal(
    isOriginAllowed("https://campus.mycollege.in", {
      requestHost: "campus.mycollege.in:443, proxy.internal",
    }),
    true
  );
});

test("isOriginAllowed permits Cloud Run, Render, Vercel, and Firebase Hosting HTTPS origins", () => {
  assert.equal(
    isOriginAllowed("https://ais-pre-abc123.asia-east1.run.app"),
    true
  );
  assert.equal(
    isOriginAllowed("https://complaintsync.onrender.com"),
    true
  );
  assert.equal(
    isOriginAllowed("https://complaintsync.vercel.app"),
    true
  );
  assert.equal(
    isOriginAllowed("https://strange-radar-1xhgq.web.app"),
    true
  );
});

test("isOriginAllowed blocks untrusted cross-origin hosts unless explicitly configured", () => {
  assert.equal(
    isOriginAllowed("https://evil-site.example", {
      requestHost: "campus.mycollege.in",
      configuredOrigins: parseConfiguredOrigins({
        CORS_ORIGIN: "https://trusted.example",
      }),
    }),
    false
  );
  assert.equal(
    isOriginAllowed("https://trusted.example", {
      requestHost: "campus.mycollege.in",
      configuredOrigins: parseConfiguredOrigins({
        CORS_ORIGIN: "https://trusted.example",
      }),
    }),
    true
  );
});
