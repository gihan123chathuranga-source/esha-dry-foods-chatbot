const path = require('node:path');
const crypto = require('node:crypto');
const multer = require('multer');
const config = require('../config/env');

const ALLOWED_MEDIA_MIMES = new Map([
  ['image/jpeg', 'image'],
  ['image/png', 'image'],
  ['image/webp', 'image'],
  ['application/pdf', 'pdf'],
  ['application/msword', 'document'],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'document'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'document'],
  ['text/plain', 'document']
]);

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, config.uploadDir);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase().replace(/[^a-z0-9.]/g, '');
    const id = crypto.randomBytes(12).toString('hex');
    cb(null, `${Date.now()}_${id}${ext}`);
  }
});

const mediaUpload = multer({
  storage,
  limits: { fileSize: 16 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (!ALLOWED_MEDIA_MIMES.has(file.mimetype)) {
      return cb(new Error('Unsupported file type. Allowed: JPG, PNG, WEBP, PDF, DOC, DOCX, XLSX, TXT.'));
    }
    cb(null, true);
  }
});

const csvUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (ext !== '.csv' && !['text/csv', 'application/vnd.ms-excel', 'text/plain'].includes(file.mimetype)) {
      return cb(new Error('Only CSV files are allowed.'));
    }
    cb(null, true);
  }
});

function inferMediaType(mimetype) {
  return ALLOWED_MEDIA_MIMES.get(mimetype) || 'document';
}

module.exports = {
  mediaUpload,
  csvUpload,
  inferMediaType
};
