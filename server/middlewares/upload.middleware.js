const multer = require("multer");

const ALLOWED_MIME_TYPES = [
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
];

const storage = multer.memoryStorage();

const fileFilter = (req, file, cb) => {
  if (ALLOWED_MIME_TYPES.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(
      new Error("Invalid file type. Only JPEG, PNG, WebP, and GIF are allowed."),
      false
    );
  }
};

// ── Single file upload (avatar) ───────────────────────────
const upload = multer({
  storage,
  limits:     { fileSize: 5 * 1024 * 1024 },
  fileFilter,
});

// ── Multiple files upload (complaint attachments) ─────────
// Max 5 images, 5MB each
const uploadComplaintFiles = multer({
  storage,
  limits: {
    fileSize:  5 * 1024 * 1024,
    files:     5,
  },
  fileFilter,
});

// ── Magic-byte verification ───────────────────────────────
// fileFilter only sees the client-declared mimetype, which is trivially
// spoofed. After multer has buffered the file, verify the actual content
// signature matches an allowed image type (and the declared mimetype).
const MIME_TO_TYPE = {
  "image/jpeg": "jpeg",
  "image/jpg": "jpeg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
};

const sniffImageType = (buf) => {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpeg";
  if (
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
  ) return "png";
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return "gif";
  if (
    buf.toString("ascii", 0, 4) === "RIFF" &&
    buf.toString("ascii", 8, 12) === "WEBP"
  ) return "webp";
  return null;
};

const verifyImageContent = (req, res, next) => {
  const files = [];
  if (req.file) files.push(req.file);
  if (Array.isArray(req.files)) files.push(...req.files);

  for (const file of files) {
    if (!file || !file.buffer) continue;
    const sniffed = sniffImageType(file.buffer);
    const expected = MIME_TO_TYPE[file.mimetype];
    if (!sniffed || (expected && sniffed !== expected)) {
      return res.status(400).json({
        success: false,
        message: "Uploaded file content does not match an allowed image type (JPEG, PNG, WebP, GIF).",
      });
    }
  }
  return next();
};

module.exports = { upload, uploadComplaintFiles, verifyImageContent, sniffImageType };