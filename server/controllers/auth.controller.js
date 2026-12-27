"use strict";

const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const admin = require("../config/firebaseadmin");
const {
  findUserById,
  findUserByEmail,
  findUserByPhone,
  createUser,
  getOrCreateFirebaseUser,
  updateUserById,
  comparePassword,
  incrementLoginAttempts,
  resetLoginAttempts,
} = require("../../src/db/users.ts");
const { getSettingsSingleton } = require("../../src/db/settings.ts");

const {
  generateAccessToken,
  generateRefreshToken,
  getJwtRefreshSecret,
} = require("../utils/generateToken");
const {
  generateOTP,
  hashOTP,
  verifyOTP: verifyOTPCode,
  getOTPExpiry,
  canResendOTP,
} = require("../utils/otpGenerator");
const { validateEmail } = require("../utils/emailValidator");

const {
  sendWelcomeEmail,
  sendEmailVerificationOTP,
  sendEmailVerifiedSuccessEmail,
  sendPasswordResetOTPEmail,
  sendPasswordResetSuccessEmail,
} = require("../services/email.service");
const { isTokenInvalidated } = require("../middlewares/auth.middleware");
const {
  extractSocialIdentityFromDecodedToken,
  sanitizeAvatarUrl,
  validatePasswordAgainstPolicy,
  isEmailServiceReady,
} = require("../../src/lib/auth-helpers.ts");

// Failed password-reset OTP attempts are tracked on the user row
// (passwordResetOTPAttempts column) so the limit survives restarts and is
// enforced consistently across server instances — max 5 before the OTP is
// invalidated.
const MAX_RESET_OTP_ATTEMPTS = 5;

const REFRESH_COOKIE_NAME = "refreshToken";

// The long-lived refresh token is also delivered as an httpOnly cookie so
// browser clients never need to persist it in localStorage (where any XSS
// could exfiltrate it). API clients may still use the token from the
// response body.
const setRefreshTokenCookie = (res, refreshToken) => {
  res.cookie(REFRESH_COOKIE_NAME, refreshToken, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/api/auth",
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });
};

const buildUserResponse = (user) => ({
  _id: user._id,
  id: user.id,
  name: user.name,
  email: user.email,
  phone: user.phone,
  role: user.role,
  provider: user.provider,
  avatar: user.avatar,
  bio: user.bio,
  course: user.course,
  year: user.year,
  isEmailVerified: user.isEmailVerified,
  isActive: user.isActive,
  createdAt: user.createdAt,
});

// ── Register ──────────────────────────────────────────────
const register = async (req, res) => {
  try {
    const { name, email, phone, password } = req.body;

    const emailCheck = validateEmail(email);
    if (!emailCheck.valid) {
      return res.status(400).json({ success: false, message: emailCheck.reason });
    }

    const settings = await getSettingsSingleton();

    const passwordCheck = validatePasswordAgainstPolicy(password, settings);
    if (!passwordCheck.valid) {
      return res.status(400).json({ success: false, message: passwordCheck.message });
    }

    const existingEmail = await findUserByEmail(emailCheck.email);
    if (existingEmail) {
      if (!existingEmail.isEmailVerified) {
        return res.status(409).json({
          success: false,
          message:
            "An account with this email already exists and is awaiting email verification. Please verify your email.",
          requiresVerification: true,
          email: existingEmail.email,
        });
      }
      return res.status(409).json({
        success: false,
        message: "An account with this email already exists. Please login.",
      });
    }

    if (phone) {
      const existingPhone = await findUserByPhone(String(phone));
      if (existingPhone) {
        return res.status(409).json({
          success: false,
          message: "This phone number is already registered.",
        });
      }
    }

    const emailServiceReady = isEmailServiceReady(settings, process.env);

    const createdUser = await createUser({
      name: name.trim(),
      email: emailCheck.email,
      phone: phone || null,
      password,
      provider: "local",
      isEmailVerified: !emailServiceReady,
    });

    if (!emailServiceReady) {
      const accessToken = generateAccessToken(createdUser._id);
      const refreshToken = generateRefreshToken(createdUser._id);
      setRefreshTokenCookie(res, refreshToken);

      return res.status(201).json({
        success: true,
        message: "Account created successfully!",
        requiresVerification: false,
        accessToken,
        refreshToken,
        user: buildUserResponse(createdUser),
      });
    }

    const otp = generateOTP();
    const hashedOTP = await hashOTP(otp);
    const otpExpiryMins = settings.otpExpiryMinutes || 10;

    const user = await updateUserById(createdUser.id, {
      emailVerificationOTP: hashedOTP,
      emailVerificationOTPExpiry: getOTPExpiry(otpExpiryMins),
      emailVerificationAttempts: 0,
      lastOTPSentAt: new Date(),
    });

    const emailResult = await sendWelcomeEmail(
      user,
      otp,
      otpExpiryMins,
      settings.emailSenderName
    );

    if (!emailResult?.success) {
      console.warn(
        "[Register] Verification email unavailable (%s) — completing registration without OTP lock.",
        emailResult?.error || "provider unavailable"
      );
      const verifiedUser = await updateUserById(createdUser.id, {
        isEmailVerified: true,
        emailVerificationOTP: null,
        emailVerificationOTPExpiry: null,
        emailVerificationAttempts: 0,
        lastOTPSentAt: null,
      });

      const accessToken = generateAccessToken(verifiedUser._id);
      const refreshToken = generateRefreshToken(verifiedUser._id);
      setRefreshTokenCookie(res, refreshToken);

      return res.status(201).json({
        success: true,
        message: "Account created successfully!",
        requiresVerification: false,
        accessToken,
        refreshToken,
        user: buildUserResponse(verifiedUser),
      });
    }

    return res.status(201).json({
      success: true,
      message: "Account created! Please check your email for the verification code.",
      requiresVerification: true,
      otpExpiryMinutes: otpExpiryMins,
      email: user.email,
    });
  } catch (err) {
    if (err.code === "UNIQUE_VIOLATION") {
      return res.status(409).json({
        success: false,
        message: `This ${err.field || "field"} is already registered.`,
      });
    }
    console.error("[Register] Error:", err);
    res.status(500).json({ success: false, message: "Registration failed. Please try again." });
  }
};

// ── Login ─────────────────────────────────────────────────
const login = async (req, res) => {
  try {
    const { email, password } = req.body;

    if (typeof email !== "string" || typeof password !== "string" || !email.trim() || !password) {
      return res.status(400).json({
        success: false,
        message: "Email and password are required.",
      });
    }

    const user = await findUserByEmail(email.toLowerCase().trim(), {
      includeSensitive: true,
    });

    if (!user) {
      return res.status(401).json({
        success: false,
        message: "No account found with this email.",
      });
    }

    if (!user.password) {
      const providerLabel =
        user.provider && user.provider !== "local" ? user.provider : "social";
      return res.status(400).json({
        success: false,
        message: `This account uses ${providerLabel} login and has no password set yet. Sign in with ${providerLabel} or use "Forgot password?" to set one.`,
      });
    }

    if (user.lockUntil && new Date(user.lockUntil) > new Date()) {
      const minutesLeft = Math.ceil((new Date(user.lockUntil) - new Date()) / (1000 * 60));
      return res.status(423).json({
        success: false,
        message: `Account locked. Try again in ${minutesLeft} minute(s).`,
      });
    }

    const isMatch = await comparePassword(password, user.password);
    if (!isMatch) {
      const settings = await getSettingsSingleton();
      const maxAttempts = settings.maxLoginAttempts || 5;
      const updated = await incrementLoginAttempts(user.id, maxAttempts);
      const isNowLocked = Boolean(updated?.lockUntil && new Date(updated.lockUntil) > new Date());
      const remaining = isNowLocked ? 0 : Math.max(0, maxAttempts - (updated?.loginAttempts || 0));
      return res.status(401).json({
        success: false,
        message: remaining > 0
          ? `Incorrect password. ${remaining} attempt(s) remaining.`
          : "Account locked due to too many failed attempts. Try again in 30 minutes.",
      });
    }

    if (user.suspendedUntil && new Date(user.suspendedUntil) > new Date()) {
      return res.status(403).json({
        success: false,
        message: "Your account has been suspended.",
        suspendedUntil: user.suspendedUntil,
        reason: user.suspensionReason,
      });
    }

    if (user.isActive === false) {
      return res.status(403).json({
        success: false,
        message: "Account deactivated. Please contact admin.",
      });
    }

    if (!user.isEmailVerified) {
      const settings = await getSettingsSingleton();
      const emailReady = isEmailServiceReady(settings, process.env);
      const cooldown = canResendOTP(user.lastOTPSentAt, 60);
      let emailUnavailable = !emailReady;
      let otpMessage = "";

      if (emailReady && cooldown.canResend) {
        const otp = generateOTP();
        const hashedOTP = await hashOTP(otp);
        const otpExpiryMins = settings.otpExpiryMinutes || 10;

        await updateUserById(user.id, {
          emailVerificationOTP: hashedOTP,
          emailVerificationOTPExpiry: getOTPExpiry(otpExpiryMins),
          emailVerificationAttempts: 0,
          lastOTPSentAt: new Date(),
        });

        const emailResult = await sendEmailVerificationOTP(
          user,
          otp,
          otpExpiryMins,
          settings.emailSenderName
        );

        if (emailResult?.success) {
          otpMessage = " A new verification code has been sent to your email.";
        } else {
          console.warn(
            "[Login] Verification email unavailable (%s) — unlocking verified-password login.",
            emailResult?.error || "provider unavailable"
          );
          emailUnavailable = true;
        }
      }

      if (emailUnavailable) {
        await updateUserById(user.id, {
          isEmailVerified: true,
          emailVerificationOTP: null,
          emailVerificationOTPExpiry: null,
          emailVerificationAttempts: 0,
          lastOTPSentAt: null,
        });
      } else {
        return res.status(403).json({
          success: false,
          message: `Please verify your email before logging in.${otpMessage}`,
          requiresVerification: true,
          email: user.email,
        });
      }
    }

    const freshUser = await resetLoginAttempts(user.id, req.ip);

    const accessToken = generateAccessToken(freshUser._id);
    const refreshToken = generateRefreshToken(freshUser._id);
    setRefreshTokenCookie(res, refreshToken);

    return res.json({
      success: true,
      message: "Login successful.",
      accessToken,
      refreshToken,
      user: buildUserResponse(freshUser),
    });
  } catch (err) {
    console.error("[Login] Error:", err);
    res.status(500).json({ success: false, message: "Login failed. Please try again." });
  }
};

// ── Social Login (Firebase Auth -> PostgreSQL Upsert) ─────
const socialLogin = async (req, res) => {
  try {
    const { idToken } = req.body;

    if (typeof idToken !== "string" || !idToken.trim()) {
      return res.status(400).json({ success: false, message: "ID token is required." });
    }

    if (!admin) {
      return res.status(503).json({
        success: false,
        message: "Social login is not configured on this server.",
      });
    }

    const decoded = await admin.verifyIdToken(idToken);
    const { uid } = decoded;
    let { email, emailVerified, provider, name, picture } =
      extractSocialIdentityFromDecodedToken(decoded);

    if (!email && uid) {
      try {
        const userRecord = await admin.getUser(uid, decoded.aud);
        email =
          (typeof userRecord.email === "string" && userRecord.email.trim()) ||
          userRecord.providerData
            ?.find((p) => typeof p?.email === "string" && p.email.trim())
            ?.email?.trim() ||
          "";
        emailVerified =
          emailVerified ||
          Boolean(userRecord.emailVerified) ||
          Boolean(email && provider === "google");
        if (!name && userRecord.displayName) name = userRecord.displayName;
        if (!picture && userRecord.photoURL) picture = userRecord.photoURL;
      } catch (err) {
        if (err.code === "auth/missing-admin-credentials") {
          console.warn("[SocialLogin] Admin user lookup skipped:", err.message);
        } else {
          console.error("[SocialLogin] Error fetching user record:", err.message);
        }
      }
    }

    if (!email || typeof email !== "string") {
      return res.status(400).json({
        success: false,
        message:
          "Email not provided by social provider. Please ensure your email is public or verified.",
      });
    }

    const safeName =
      (typeof name === "string" && name.trim()) ||
      (typeof req.body.name === "string" && req.body.name.trim()) ||
      email.split("@")[0];
    const safeAvatar = sanitizeAvatarUrl(picture);

    const { user, created } = await getOrCreateFirebaseUser({
      uid,
      email: email.toLowerCase().trim(),
      name: safeName,
      avatar: safeAvatar,
      provider,
      emailVerified,
    });

    // Always enforce suspension & deactivation checks regardless of created flag
    if (user.suspendedUntil && new Date(user.suspendedUntil) > new Date()) {
      return res.status(403).json({
        success: false,
        message: "Your account has been suspended.",
        suspendedUntil: user.suspendedUntil,
        reason: user.suspensionReason,
      });
    }
    if (user.isActive === false) {
      return res.status(403).json({
        success: false,
        message: "Account deactivated. Please contact admin.",
      });
    }

    if (created) {
      const settings = await getSettingsSingleton();
      if (isEmailServiceReady(settings, process.env)) {
        sendEmailVerifiedSuccessEmail(user, settings.emailSenderName).catch((err) =>
          console.error("[SocialLogin] Welcome email failed:", err.message)
        );
      }
    }

    const accessToken = generateAccessToken(user._id);
    const refreshToken = generateRefreshToken(user._id);
    setRefreshTokenCookie(res, refreshToken);

    return res.json({
      success: true,
      isNewUser: created,
      message: created ? "Account created and logged in." : "Login successful.",
      accessToken,
      refreshToken,
      user: buildUserResponse(user),
    });
  } catch (err) {
    console.error("[SocialLogin] Error:", err);
    if (err.code === "UNVERIFIED_SOCIAL_EMAIL") {
      return res.status(403).json({ success: false, message: err.message });
    }
    if (err.code === "auth/id-token-expired" || err.code === "auth/id-token-revoked") {
      return res.status(401).json({ success: false, message: "Session expired. Please sign in again." });
    }
    if (err.code === "auth/argument-error" || err.code === "auth/invalid-id-token") {
      return res.status(401).json({ success: false, message: "Invalid authentication token." });
    }
    if (err.code === "auth/user-disabled") {
      return res.status(403).json({ success: false, message: "This social account has been disabled." });
    }
    res.status(500).json({ success: false, message: "Social login failed. Please try again." });
  }
};

// ── Refresh Token ─────────────────────────────────────────
const refreshTokenController = async (req, res) => {
  try {
    const refreshToken = req.body?.refreshToken || req.cookies?.[REFRESH_COOKIE_NAME];
    if (!refreshToken || typeof refreshToken !== "string") {
      return res.status(401).json({ success: false, message: "No refresh token" });
    }
    if (await isTokenInvalidated(refreshToken)) {
      return res.status(401).json({ success: false, message: "Session has been logged out. Please login again." });
    }
    const decoded = jwt.verify(refreshToken, getJwtRefreshSecret());
    if (!decoded?.id) {
      return res.status(401).json({ success: false, message: "Invalid refresh token" });
    }

    const user = await findUserById(decoded.id, { includeSensitive: true });
    if (!user) {
      return res.status(401).json({ success: false, message: "User no longer exists" });
    }
    if (user.isActive === false) {
      return res.status(403).json({
        success: false,
        message: "Account deactivated. Please contact admin.",
      });
    }
    if (user.suspendedUntil && new Date(user.suspendedUntil) > new Date()) {
      return res.status(403).json({
        success: false,
        message: "Account suspended.",
        suspendedUntil: user.suspendedUntil,
      });
    }
    if (user.lockUntil && new Date(user.lockUntil) > new Date()) {
      return res.status(423).json({ success: false, message: "Account temporarily locked." });
    }

    const accessToken = generateAccessToken(user._id);
    // Re-issue the cookie so body-only legacy sessions migrate to httpOnly.
    setRefreshTokenCookie(res, refreshToken);
    res.json({ success: true, accessToken });
  } catch {
    res.status(401).json({
      success: false,
      message: "Invalid or expired refresh token",
    });
  }
};

// ── Get Me ────────────────────────────────────────────────
const getMe = async (req, res) => {
  try {
    const user = await findUserById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: "User not found" });
    }
    res.json({ success: true, user });
  } catch {
    res.status(500).json({ success: false, message: "Failed to get user" });
  }
};

// ── Forgot Password ───────────────────────────────────────
const forgotPassword = async (req, res) => {
  try {
    const { email } = req.body;

    if (!email) {
      return res.status(400).json({ success: false, message: "Please enter your email address." });
    }

    const emailCheck = validateEmail(email);
    if (!emailCheck.valid) {
      return res.status(400).json({ success: false, message: emailCheck.reason });
    }

    const settings = await getSettingsSingleton();

    if (!isEmailServiceReady(settings, process.env)) {
      return res.status(503).json({
        success: false,
        message: "Email service is not configured yet. Please add Brevo keys in server settings or contact admin.",
      });
    }

    const user = await findUserByEmail(emailCheck.email, { includeSensitive: true });

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "No account found with this email. Please register first.",
      });
    }

    if (user.suspendedUntil && new Date(user.suspendedUntil) > new Date()) {
      return res.status(403).json({
        success: false,
        message: "Your account is suspended. Please contact admin.",
      });
    }

    if (user.isActive === false) {
      return res.status(403).json({
        success: false,
        message: "Account deactivated. Please contact admin.",
      });
    }

    const otpExpiryMinutes = settings.otpExpiryMinutes || 10;
    const otp = generateOTP();
    const hashedOTP = await hashOTP(otp);
    const expiry = getOTPExpiry(otpExpiryMinutes);

    await updateUserById(user.id, {
      passwordResetOTP: hashedOTP,
      passwordResetOTPExpiry: expiry,
      passwordResetToken: null,
      passwordResetTokenExpiry: null,
      passwordResetOTPAttempts: 0,
    });

    const emailResult = await sendPasswordResetOTPEmail(
      user,
      otp,
      otpExpiryMinutes,
      settings.emailSenderName
    );

    if (!emailResult?.success) {
      await updateUserById(user.id, {
        passwordResetOTP: null,
        passwordResetOTPExpiry: null,
      });
      return res.status(503).json({
        success: false,
        message:
          "Email delivery service is currently unavailable. Please contact an administrator.",
      });
    }

    return res.status(200).json({
      success: true,
      message: `OTP sent to your email. Valid for ${otpExpiryMinutes} minutes.`,
    });
  } catch (err) {
    console.error("[ForgotPassword] Error:", err);
    res.status(500).json({ success: false, message: "Failed to send OTP. Please try again." });
  }
};

// ── Verify OTP ────────────────────────────────────────────
const verifyOTP = async (req, res) => {
  try {
    const { email, otp } = req.body;

    if (typeof email !== "string" || !email.trim() || typeof otp !== "string" || !otp.trim()) {
      return res.status(400).json({ success: false, message: "Email and OTP are required." });
    }
    if (!/^\d{6}$/.test(otp)) {
      return res.status(400).json({ success: false, message: "OTP must be exactly 6 digits." });
    }

    const user = await findUserByEmail(email.toLowerCase().trim(), {
      includeSensitive: true,
    });

    if (!user) {
      return res.status(404).json({ success: false, message: "No account found with this email." });
    }

    if (!user.passwordResetOTP) {
      return res.status(400).json({
        success: false,
        message: "No active OTP found. Please request a new OTP first.",
      });
    }

    if (new Date(user.passwordResetOTPExpiry) < new Date()) {
      await updateUserById(user.id, {
        passwordResetOTP: null,
        passwordResetOTPExpiry: null,
        passwordResetOTPAttempts: 0,
      });
      return res.status(400).json({ success: false, message: "OTP has expired. Please request a new one." });
    }

    const currentAttempts = Number(user.passwordResetOTPAttempts || 0);
    if (currentAttempts >= MAX_RESET_OTP_ATTEMPTS) {
      await updateUserById(user.id, {
        passwordResetOTP: null,
        passwordResetOTPExpiry: null,
        passwordResetOTPAttempts: 0,
      });
      return res.status(429).json({
        success: false,
        message: "Too many incorrect OTP attempts. Please request a new OTP.",
      });
    }

    const isMatch = await bcrypt.compare(otp, user.passwordResetOTP);
    if (!isMatch) {
      const nextAttempts = currentAttempts + 1;
      if (nextAttempts >= MAX_RESET_OTP_ATTEMPTS) {
        await updateUserById(user.id, {
          passwordResetOTP: null,
          passwordResetOTPExpiry: null,
          passwordResetOTPAttempts: 0,
        });
        return res.status(429).json({
          success: false,
          message: "Too many incorrect OTP attempts. Please request a new OTP.",
        });
      }
      await updateUserById(user.id, { passwordResetOTPAttempts: nextAttempts });
      return res.status(400).json({
        success: false,
        message: `Incorrect OTP. ${MAX_RESET_OTP_ATTEMPTS - nextAttempts} attempt(s) remaining.`,
      });
    }

    const rawToken = crypto.randomBytes(32).toString("hex");
    const hashedToken = await bcrypt.hash(rawToken, 10);
    const tokenExpiry = new Date(Date.now() + 10 * 60 * 1000);

    await updateUserById(user.id, {
      passwordResetOTP: null,
      passwordResetOTPExpiry: null,
      passwordResetOTPAttempts: 0,
      passwordResetToken: hashedToken,
      passwordResetTokenExpiry: tokenExpiry,
    });

    return res.status(200).json({
      success: true,
      message: "OTP verified successfully. You can now set a new password.",
      resetToken: rawToken,
      email: user.email,
    });
  } catch (err) {
    console.error("[VerifyOTP] Error:", err);
    res.status(500).json({ success: false, message: "Verification failed. Please try again." });
  }
};

// ── Reset Password ────────────────────────────────────────
const resetPassword = async (req, res) => {
  try {
    const { email, resetToken, newPassword, confirmPassword } = req.body;

    if (typeof email !== "string" || !email.trim() || typeof resetToken !== "string" || !resetToken) {
      return res.status(400).json({ success: false, message: "Invalid reset session. Please start over." });
    }
    if (typeof newPassword !== "string" || typeof confirmPassword !== "string" || !newPassword || !confirmPassword) {
      return res.status(400).json({ success: false, message: "Please fill in both password fields." });
    }
    if (newPassword !== confirmPassword) {
      return res.status(400).json({ success: false, message: "Passwords do not match." });
    }

    const settings = await getSettingsSingleton();
    const passwordCheck = validatePasswordAgainstPolicy(newPassword, settings);
    if (!passwordCheck.valid) {
      return res.status(400).json({ success: false, message: passwordCheck.message });
    }

    const user = await findUserByEmail(email.toLowerCase().trim(), {
      includeSensitive: true,
    });

    if (!user || !user.passwordResetToken) {
      return res.status(400).json({ success: false, message: "Reset session not found. Please request a new OTP." });
    }
    if (new Date(user.passwordResetTokenExpiry) < new Date()) {
      await updateUserById(user.id, {
        passwordResetToken: null,
        passwordResetTokenExpiry: null,
      });
      return res.status(400).json({ success: false, message: "Reset session expired. Please request a new OTP." });
    }

    const isTokenValid = await bcrypt.compare(resetToken, user.passwordResetToken);
    if (!isTokenValid) {
      return res.status(400).json({ success: false, message: "Invalid reset token. Please start over." });
    }

    if (user.password) {
      const isSamePassword = await bcrypt.compare(newPassword, user.password);
      if (isSamePassword) {
        return res.status(400).json({
          success: false,
          message: "New password cannot be the same as your current password.",
        });
      }
    }

    await updateUserById(user.id, {
      password: newPassword,
      isEmailVerified: true,
      passwordResetToken: null,
      passwordResetTokenExpiry: null,
      loginAttempts: 0,
      lockUntil: null,
    });

    if (isEmailServiceReady(settings, process.env)) {
      sendPasswordResetSuccessEmail(user, settings.emailSenderName).catch(
        (err) => console.error("[ResetPassword] Email failed:", err.message)
      );
    }

    return res.status(200).json({
      success: true,
      message: "Password reset successful! You can now log in.",
    });
  } catch (err) {
    console.error("[ResetPassword] Error:", err);
    res.status(500).json({ success: false, message: "Password reset failed. Please try again." });
  }
};

// ── Verify Email ──────────────────────────────────────────
const verifyEmail = async (req, res) => {
  try {
    const { email, otp } = req.body;

    if (typeof email !== "string" || !email.trim() || typeof otp !== "string" || !otp.trim()) {
      return res.status(400).json({ success: false, message: "Email and OTP are required." });
    }
    if (!/^\d{6}$/.test(otp)) {
      return res.status(400).json({ success: false, message: "OTP must be exactly 6 digits." });
    }

    const user = await findUserByEmail(email.toLowerCase().trim(), {
      includeSensitive: true,
    });

    if (!user) {
      return res.status(404).json({ success: false, message: "Account not found." });
    }
    if (user.isEmailVerified) {
      return res.status(400).json({ success: false, message: "Email is already verified. Please login." });
    }
    if (!user.emailVerificationOTP) {
      return res.status(400).json({
        success: false,
        message: "No verification code found. Please request a new one.",
      });
    }
    if (new Date(user.emailVerificationOTPExpiry) < new Date()) {
      await updateUserById(user.id, {
        emailVerificationOTP: null,
        emailVerificationOTPExpiry: null,
      });
      return res.status(400).json({
        success: false,
        message: "Verification code expired. Please request a new one.",
      });
    }
    if ((user.emailVerificationAttempts || 0) >= 5) {
      return res.status(429).json({
        success: false,
        message: "Too many failed attempts. Please request a new code.",
      });
    }

    const isValid = await verifyOTPCode(otp, user.emailVerificationOTP);
    if (!isValid) {
      const nextAttempts = (user.emailVerificationAttempts || 0) + 1;
      await updateUserById(user.id, { emailVerificationAttempts: nextAttempts });
      return res.status(400).json({
        success: false,
        message: `Incorrect code. ${5 - nextAttempts} attempts remaining.`,
      });
    }

    const verifiedUser = await updateUserById(user.id, {
      isEmailVerified: true,
      emailVerificationOTP: null,
      emailVerificationOTPExpiry: null,
      emailVerificationAttempts: 0,
      lastOTPSentAt: null,
    });

    const settings = await getSettingsSingleton();
    if (isEmailServiceReady(settings, process.env)) {
      sendEmailVerifiedSuccessEmail(verifiedUser, settings.emailSenderName).catch(
        (err) => console.error("[VerifyEmail] Success email failed:", err.message)
      );
    }

    const accessToken = generateAccessToken(verifiedUser._id);
    const refreshToken = generateRefreshToken(verifiedUser._id);
    setRefreshTokenCookie(res, refreshToken);

    return res.json({
      success: true,
      message: "Email verified successfully! Welcome aboard!",
      accessToken,
      refreshToken,
      user: buildUserResponse(verifiedUser),
    });
  } catch (err) {
    console.error("[VerifyEmail] Error:", err);
    res.status(500).json({ success: false, message: "Verification failed. Please try again." });
  }
};

// ── Resend Verification OTP ───────────────────────────────
const resendVerificationOTP = async (req, res) => {
  try {
    const { email } = req.body;

    if (typeof email !== "string" || !email.trim()) {
      return res.status(400).json({ success: false, message: "Email is required." });
    }

    const user = await findUserByEmail(email.toLowerCase().trim(), {
      includeSensitive: true,
    });

    if (!user) {
      return res.status(404).json({ success: false, message: "Account not found." });
    }
    if (user.isEmailVerified) {
      return res.status(400).json({ success: false, message: "Email is already verified. Please login." });
    }

    const cooldownCheck = canResendOTP(user.lastOTPSentAt, 60);
    if (!cooldownCheck.canResend) {
      return res.status(429).json({
        success: false,
        message: `Please wait ${cooldownCheck.waitSeconds} seconds before requesting a new code.`,
        waitSeconds: cooldownCheck.waitSeconds,
      });
    }

    const settings = await getSettingsSingleton();
    if (!isEmailServiceReady(settings, process.env)) {
      return res.status(503).json({
        success: false,
        message: "Email service is not configured yet. Please contact admin to verify your account.",
      });
    }

    const otpExpiryMinutes = settings.otpExpiryMinutes || 10;

    const otp = generateOTP();
    const hashedOTP = await hashOTP(otp);

    await updateUserById(user.id, {
      emailVerificationOTP: hashedOTP,
      emailVerificationOTPExpiry: getOTPExpiry(otpExpiryMinutes),
      emailVerificationAttempts: 0,
      lastOTPSentAt: new Date(),
    });

    const emailResult = await sendEmailVerificationOTP(
      user,
      otp,
      otpExpiryMinutes,
      settings.emailSenderName
    );

    if (!emailResult?.success) {
      return res.status(503).json({
        success: false,
        message:
          "Email delivery is currently unavailable. Please go back and log in directly with your password.",
      });
    }

    return res.json({
      success: true,
      message: `New verification code sent! Valid for ${otpExpiryMinutes} minutes.`,
      otpExpiryMinutes,
    });
  } catch (err) {
    console.error("[ResendOTP] Error:", err);
    res.status(500).json({ success: false, message: "Failed to resend code. Please try again." });
  }
};

module.exports = {
  register,
  login,
  socialLogin,
  refreshToken: refreshTokenController,
  getMe,
  forgotPassword,
  verifyOTP,
  resetPassword,
  verifyEmail,
  resendVerificationOTP,
};
