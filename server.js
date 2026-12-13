require('dotenv').config();
const express = require('express');
const multer = require('multer');
const { google } = require('googleapis');
const cors = require('cors');
const path = require('path');
const { Readable } = require('stream');

const app = express();
const PORT = process.env.PORT || 3000;
const FOLDER_ID = process.env.GOOGLE_DRIVE_FOLDER_ID;
const KEY_FILE = process.env.GOOGLE_APPLICATION_CREDENTIALS || './service-account-key.json';

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 50 * 1024 * 1024, // 50 MB limit
  },
});

function getDriveClient() {
  if (process.env.GOOGLE_SERVICE_ACCOUNT_JSON) {
    const credentials = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
    const auth = new google.auth.GoogleAuth({
      credentials,
      scopes: ['https://www.googleapis.com/auth/drive'],
    });
    return google.drive({ version: 'v3', auth });
  }

  const fs = require('fs');
  const renderSecretPath = '/etc/secrets/service-account-key.json';
  const localPath = path.resolve(__dirname, KEY_FILE);
  const keyFile = fs.existsSync(renderSecretPath) ? renderSecretPath : localPath;

  const auth = new google.auth.GoogleAuth({
    keyFile,
    scopes: ['https://www.googleapis.com/auth/drive'],
  });
  return google.drive({ version: 'v3', auth });
}

function checkConfig(res) {
  if (!FOLDER_ID) {
    res.status(500).json({
      error: 'GOOGLE_DRIVE_FOLDER_ID təyin edilməyib. Zəhmət olmasa .env faylını yoxlayın.',
    });
    return false;
  }
  return true;
}

// Konfiqurasiya statusunu yoxlamaq
app.get('/api/status', (req, res) => {
  res.json({
    configured: Boolean(FOLDER_ID),
    bucketName: FOLDER_ID ? `Google Drive (${FOLDER_ID.slice(0, 8)}...)` : null,
  });
});

// Bütün faylları siyahılamaq
app.get('/api/files', async (req, res) => {
  if (!checkConfig(res)) return;

  try {
    const drive = getDriveClient();
    const response = await drive.files.list({
      q: `'${FOLDER_ID}' in parents and trashed = false`,
      fields: 'files(id, name, size, mimeType, modifiedTime, appProperties)',
      orderBy: 'modifiedTime desc',
      pageSize: 100,
    });

    const files = (response.data.files || []).map((file) => {
      const props = file.appProperties || {};
      return {
        name: file.id, // Drive file ID
        originalName: props.originalName || file.name,
        studentName: props.studentName || '',
        subject: props.subject || '',
        note: props.note || '',
        size: Number(file.size || 0),
        contentType: file.mimeType || 'application/octet-stream',
        updated: file.modifiedTime,
      };
    });

    res.json({ files });
  } catch (err) {
    console.error('Google Drive oxuma xətası:', err);
    res.status(500).json({
      error: 'Google Drive-dan fayllar oxunarkən xəta baş verdi: ' + err.message,
    });
  }
});

// Fayl yükləmək
app.post('/api/upload', upload.single('file'), async (req, res) => {
  if (!checkConfig(res)) return;

  if (!req.file) {
    return res.status(400).json({ error: 'Yükləmək üçün fayl seçilməyib.' });
  }

  try {
    const drive = getDriveClient();
    const { studentName = '', subject = '', note = '' } = req.body;
    const safeOriginalName = Buffer.from(req.file.originalname, 'latin1').toString('utf8');

    const fileMetadata = {
      name: safeOriginalName,
      parents: [FOLDER_ID],
      appProperties: {
        originalName: safeOriginalName,
        studentName: studentName.trim(),
        subject: subject.trim(),
        note: note.trim(),
      },
    };

    const media = {
      mimeType: req.file.mimetype,
      body: Readable.from(req.file.buffer),
    };

    const response = await drive.files.create({
      resource: fileMetadata,
      media,
      fields: 'id, name, size',
    });

    res.status(201).json({
      message: 'Fayl uğurla Google Drive-a yükləndi!',
      file: {
        name: response.data.id,
        originalName: safeOriginalName,
        studentName: studentName.trim(),
        subject: subject.trim(),
        note: note.trim(),
        size: req.file.size,
      },
    });
  } catch (err) {
    console.error('Google Drive yükləmə xətası:', err);
    res.status(500).json({
      error: 'Fayl Google Drive-a yüklənərkən xəta baş verdi: ' + err.message,
    });
  }
});

// Faylı endirmək (download)
app.get('/api/files/:id/download', async (req, res) => {
  if (!checkConfig(res)) return;

  try {
    const fileId = req.params.id;
    const drive = getDriveClient();

    const metaRes = await drive.files.get({
      fileId,
      fields: 'name, mimeType, appProperties',
    });

    const originalName = metaRes.data.appProperties?.originalName || metaRes.data.name;
    res.setHeader(
      'Content-Disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent(originalName)}`
    );
    if (metaRes.data.mimeType) {
      res.setHeader('Content-Type', metaRes.data.mimeType);
    }

    const fileStream = await drive.files.get(
      { fileId, alt: 'media' },
      { responseType: 'stream' }
    );
    fileStream.data.pipe(res);
  } catch (err) {
    console.error('Endirmə xətası:', err);
    res.status(500).json({ error: 'Fayl endirilərkən xəta baş verdi: ' + err.message });
  }
});

// Faylı silmək
app.delete('/api/files/:id', async (req, res) => {
  if (!checkConfig(res)) return;

  try {
    const fileId = req.params.id;
    const drive = getDriveClient();
    await drive.files.delete({ fileId });
    res.json({ message: 'Fayl Google Drive-dan silindi.' });
  } catch (err) {
    console.error('Silmə xətası:', err);
    res.status(500).json({ error: 'Fayl silinərkən xəta baş verdi: ' + err.message });
  }
});

app.listen(PORT, () => {
  console.log(`Server işə düşdü: http://localhost:${PORT}`);
  if (!FOLDER_ID) {
    console.warn('DİQQƏT: GOOGLE_DRIVE_FOLDER_ID təyin edilməyib (.env faylını yaradın).');
  }
});
