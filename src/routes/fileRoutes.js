const { Router } = require('express');
const { env } = require('../config/env');
const { sendJsonError } = require('../utils/http');
const {
  extractUploadFileFromRequest,
  getStoredFileUrl,
  saveUploadedFile,
  uploadBodyParser,
} = require('../services/fileService');

const router = Router();

router.post('/files/upload', uploadBodyParser, async (req, res) => {
  try {
    const uploadFile = extractUploadFileFromRequest(req);
    const fileMeta = await saveUploadedFile(uploadFile);
    const url = getStoredFileUrl(fileMeta);
    const urlExpiresAt = new Date(
      Date.now() + (env.ossSignedUrlExpiresSeconds * 1000),
    ).toISOString();

    res.json({
      code: 200,
      msg: 'ok',
      data: {
        fileId: fileMeta.fileId,
        fileName: fileMeta.fileName,
        mimeType: fileMeta.mimeType,
        size: fileMeta.size,
        url,
        urlExpiresAt,
        createdAt: fileMeta.createdAt,
      },
    });
  } catch (error) {
    return sendJsonError(res, error, '文件上传失败');
  }
});

module.exports = router;
