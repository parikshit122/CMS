import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeSocialProvider,
  extractSocialIdentityFromDecodedToken,
  sanitizeAvatarUrl,
  canLinkSocialAccount,
  validatePasswordAgainstPolicy,
  isEmailServiceReady,
} from "./auth-helpers.ts";
import emailValidator from "../../server/utils/emailValidator.js";

const { validateEmail } = emailValidator;

describe("auth-helpers — social provider & avatar sanitization", () => {
  it("normalizes known Firebase sign_in_provider values and ignores untrusted inputs", () => {
    assert.equal(normalizeSocialProvider("google.com"), "google");
    assert.equal(normalizeSocialProvider("github.com"), "github");
    assert.equal(normalizeSocialProvider("twitter.com"), "twitter");
    assert.equal(normalizeSocialProvider("facebook.com"), "facebook");
    assert.equal(normalizeSocialProvider("custom-spoofed"), "social");
    assert.equal(normalizeSocialProvider(undefined), "social");
  });

  it("extracts email from top-level claim when present", () => {
    const res = extractSocialIdentityFromDecodedToken({
      email: "  user@college.edu  ",
      email_verified: true,
      name: "  Alex Student ",
      picture: "https://lh3.googleusercontent.com/a/photo.jpg",
      firebase: {
        sign_in_provider: "google.com",
        identities: { email: ["other@college.edu"] },
      },
    });
    assert.deepEqual(res, {
      email: "user@college.edu",
      emailVerified: true,
      provider: "google",
      name: "Alex Student",
      picture: "https://lh3.googleusercontent.com/a/photo.jpg",
    });
  });

  it("falls back to firebase.identities.email for Google multi-account mode tokens", () => {
    const res = extractSocialIdentityFromDecodedToken({
      name: "Parikshit",
      picture: "https://lh3.googleusercontent.com/a/pic.jpg",
      firebase: {
        sign_in_provider: "google.com",
        identities: {
          "google.com": ["12345"],
          email: ["parikshitwadkar96@gmail.com"],
        },
      },
    });
    assert.deepEqual(res, {
      email: "parikshitwadkar96@gmail.com",
      emailVerified: true,
      provider: "google",
      name: "Parikshit",
      picture: "https://lh3.googleusercontent.com/a/pic.jpg",
    });
  });

  it("keeps emailVerified false for non-Google identity fallback when email_verified is omitted", () => {
    const res = extractSocialIdentityFromDecodedToken({
      firebase: {
        sign_in_provider: "github.com",
        identities: {
          email: ["dev@example.com"],
        },
      },
    });
    assert.equal(res.email, "dev@example.com");
    assert.equal(res.provider, "github");
    assert.equal(res.emailVerified, false);
  });

  it("honors explicit email_verified: false even for Google tokens", () => {
    const res = extractSocialIdentityFromDecodedToken({
      email_verified: false,
      firebase: {
        sign_in_provider: "google.com",
        identities: {
          email: ["unverified@gmail.com"],
        },
      },
    });
    assert.equal(res.email, "unverified@gmail.com");
    assert.equal(res.emailVerified, false);
  });

  it("allows only valid https avatar URLs and strips unsafe schemes", () => {
    assert.equal(
      sanitizeAvatarUrl("https://lh3.googleusercontent.com/a/photo.jpg"),
      "https://lh3.googleusercontent.com/a/photo.jpg"
    );
    assert.equal(sanitizeAvatarUrl("javascript:alert(1)"), "");
    assert.equal(sanitizeAvatarUrl("http://insecure.example/a.png"), "");
    assert.equal(sanitizeAvatarUrl("data:image/svg+xml,<svg/>"), "");
    assert.equal(sanitizeAvatarUrl("not-a-url"), "");
  });
});

describe("auth-helpers — safe social account linking guard", () => {
  it("allows returning social user with matching Firebase UID", () => {
    const res = canLinkSocialAccount({
      existingUid: "uid-123",
      incomingUid: "uid-123",
      emailVerified: false,
    });
    assert.equal(res.allowed, true);
  });

  it("blocks linking unverified social email onto existing local account", () => {
    const res = canLinkSocialAccount({
      existingUid: null,
      incomingUid: "uid-new",
      emailVerified: false,
    });
    assert.equal(res.allowed, false);
    assert.match(res.reason || "", /not verified/i);
  });

  it("allows linking verified social email onto existing local account", () => {
    const res = canLinkSocialAccount({
      existingUid: null,
      incomingUid: "uid-new",
      emailVerified: true,
    });
    assert.equal(res.allowed, true);
  });
});

describe("auth-helpers — dynamic password policy & email service readiness", () => {
  it("enforces default strong password rules and respects custom admin policy", () => {
    assert.equal(validatePasswordAgainstPolicy("weak").valid, false);
    assert.equal(validatePasswordAgainstPolicy("NoSpecial1").valid, false);
    assert.equal(validatePasswordAgainstPolicy("Strong@123").valid, true);

    assert.equal(
      validatePasswordAgainstPolicy("Short@1", { passwordMinLength: 10 }).valid,
      false
    );
    assert.equal(
      validatePasswordAgainstPolicy("Relaxed123", {
        passwordRequireSpecial: false,
      }).valid,
      true
    );
  });

  it("requires emailEnabled AND Brevo credentials for email readiness", () => {
    assert.equal(
      isEmailServiceReady({ emailEnabled: true }, { BREVO_API_KEY: "k", EMAIL_FROM: "a@b.com" }),
      true
    );
    assert.equal(
      isEmailServiceReady({ emailEnabled: true }, { BREVO_API_KEY: "", EMAIL_FROM: "a@b.com" }),
      false
    );
    assert.equal(
      isEmailServiceReady({ emailEnabled: false }, { BREVO_API_KEY: "k", EMAIL_FROM: "a@b.com" }),
      false
    );
  });
});

describe("emailValidator — realistic vs disposable/throwaway emails", () => {
  it("accepts legitimate emails including words starting with test/demo", () => {
    assert.equal(validateEmail("tesla.student@gmail.com").valid, true);
    assert.equal(validateEmail("demographics@college.edu").valid, true);
    assert.equal(validateEmail("  parikshitwadkar96@gmail.com  ").valid, true);
  });

  it("rejects disposable domains and throwaway usernames", () => {
    assert.equal(validateEmail("student@tempmail.com").valid, false);
    assert.equal(validateEmail("test@gmail.com").valid, false);
    assert.equal(validateEmail("test123@gmail.com").valid, false);
    assert.equal(validateEmail("demo_user@gmail.com").valid, false);
    assert.equal(validateEmail("123456@gmail.com").valid, false);
  });
});
