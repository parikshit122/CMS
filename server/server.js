require("dotenv").config();

const http = require("http");
const { Server } = require("socket.io");
const jwt = require("jsonwebtoken");
const app = require("./app");
const { getJwtSecret } = require("./utils/generateToken");
const { isTokenInvalidated } = require("./middlewares/auth.middleware");
const adminAuth = require("./config/firebaseadmin");
const { pool } = require("../src/db/index.ts");
const {
  findUserById,
  findUserByUid,
} = require("../src/db/users.ts");
const {
  startSlaEscalationScheduler,
  stopSlaEscalationScheduler,
} = require("./services/escalation.service");

const PORT = process.env.RENDER ? Number(process.env.PORT) || 10000 : 3000;
const HOST = "0.0.0.0";
const isDev = process.env.NODE_ENV !== "production";

// ── Create HTTP server from Express app ───────────────────
const httpServer = http.createServer(app);

const {
  isOriginAllowed,
  parseConfiguredOrigins,
} = require("../src/lib/cors-policy.ts");

// ── Attach socket.io ──────────────────────────────────────
const configuredOrigins = parseConfiguredOrigins(process.env);

const io = new Server(httpServer, {
  cors: {
    origin: true,
    methods: ["GET", "POST"],
    credentials: true,
  },
  allowRequest: (req, cb) => {
    const origin = req.headers.origin;
    const requestHost = req.headers.host || req.headers["x-forwarded-host"];
    if (isOriginAllowed(origin, { requestHost, configuredOrigins })) {
      return cb(null, true);
    }
    return cb(`CORS blocked: ${origin}`, false);
  },
  transports: ["websocket", "polling"],
});

// ── Socket authentication middleware ──────────────────────
io.use(async (socket, next) => {
  try {
    const token = socket.handshake.auth?.token;
    if (!token) return next(new Error("Authentication required"));

    // Honor logout revocation symmetrically with HTTP auth (protect).
    if (await isTokenInvalidated(token)) {
      return next(new Error("Token has been invalidated"));
    }

    let user = null;
    try {
      const decoded = jwt.verify(token, getJwtSecret());
      if (decoded?.id) {
        user = await findUserById(decoded.id, { includeSensitive: true });
      }
    } catch {
      if (adminAuth) {
        const decodedFirebase = await adminAuth.verifyIdToken(token);
        if (decodedFirebase?.uid) {
          user = await findUserByUid(decodedFirebase.uid);
        }
      }
    }

    if (!user) return next(new Error("User not found"));
    if (user.isActive === false) return next(new Error("Account deactivated"));
    if (user.lockUntil && new Date(user.lockUntil) > new Date()) {
      return next(new Error("Account locked"));
    }
    if (user.suspendedUntil && new Date(user.suspendedUntil) > new Date()) {
      return next(new Error("Account suspended"));
    }

    const {
      password: _sp,
      passwordResetOTP: _srp,
      passwordResetToken: _srpt,
      emailVerificationOTP: _sevo,
      ...safeSocketUser
    } = user;
    socket.user = safeSocketUser;
    next();
  } catch {
    next(new Error("Invalid token"));
  }
});

// ── Socket connection handler ─────────────────────────────
io.on("connection", (socket) => {
  const user = socket.user;

  socket.join(`user:${user._id}`);
  socket.join(`role:${user.role}`);

  socket.on("disconnect", () => {});
  socket.on("ping", () => socket.emit("pong"));
});

app.set("io", io);

// ── Start server (pg.Pool connects lazily on demand) ──────
httpServer.listen(PORT, HOST, () => {
  console.log(`🚀 Server running on http://${HOST}:${PORT}`);
  startSlaEscalationScheduler(app);
});

// ── Graceful shutdown ─────────────────────────────────────
const shutdown = (signal) => {
  if (isDev) console.log(`\n${signal} received. Shutting down...`);
  stopSlaEscalationScheduler();
  httpServer.close(() => {
    pool.end().finally(() => process.exit(0));
  });
};

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

process.on("unhandledRejection", (reason) => {
  console.error("⚠️  Unhandled Rejection:", reason?.message || reason);
});

process.on("uncaughtException", (err) => {
  console.error("❌ Uncaught Exception:", err.message);
});