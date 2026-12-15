const path = require('node:path');
const multer = require('multer');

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

const mediaUpload = multer({
  storage: multer.memoryStorage(),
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
