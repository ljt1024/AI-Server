const { env } = require('../config/env');
const { createHttpError } = require('../utils/http');
const { normalizeFilesFromIds } = require('./fileService');
const { isImageLikeFile } = require('../utils/upload');

function normalizeInlineFiles(files) {
  if (!Array.isArray(files)) {
    throw createHttpError(400, 'files 必须为数组');
  }

  return files.map((rawFile, index) => {
    if (!rawFile || typeof rawFile !== 'object') {
      throw createHttpError(400, `files[${index}] 格式无效`);
    }

    const name = typeof rawFile.name === 'string' && rawFile.name.trim()
      ? rawFile.name.trim()
      : `file_${index + 1}`;
    const type = typeof rawFile.type === 'string' && rawFile.type.trim()
      ? rawFile.type.trim()
      : 'unknown';
    const url = typeof rawFile.url === 'string' ? rawFile.url.trim() : '';
    const content = typeof rawFile.content === 'string'
      ? rawFile.content
      : (typeof rawFile.text === 'string' ? rawFile.text : '');

    if (!url && !content) {
      throw createHttpError(400, `files[${index}] 至少需要提供 url 或 content/text`);
    }

    return {
      name,
      type,
      url,
      content,
      note: '',
      fileId: '',
      isImage: isImageLikeFile(name, type) && Boolean(url),
    };
  });
}

function supportsVisionMessages(modelConfig) {
  return Boolean(modelConfig.supportsVision);
}

function createImageContentPart(url) {
  return {
    type: 'image_url',
    image_url: {
      url,
    },
  };
}

function createTextContentPart(text) {
  return {
    type: 'text',
    text,
  };
}

function normalizeMessageContentParts(content) {
  if (Array.isArray(content)) {
    return [...content];
  }
  if (typeof content === 'string' && content.trim()) {
    return [createTextContentPart(content)];
  }
  return [];
}

function injectImageFilesIntoMessages(messages, imageFiles) {
  if (!Array.isArray(imageFiles) || imageFiles.length === 0) {
    return messages;
  }

  const nextMessages = messages.map((message) => ({ ...message }));
  const imageParts = imageFiles.map((file) => createImageContentPart(file.url));
  let targetIndex = -1;

  for (let index = nextMessages.length - 1; index >= 0; index -= 1) {
    if (nextMessages[index]?.role === 'user') {
      targetIndex = index;
      break;
    }
  }

  if (targetIndex === -1) {
    nextMessages.push({
      role: 'user',
      content: imageParts,
    });
    return nextMessages;
  }

  const targetMessage = nextMessages[targetIndex];
  const existingParts = normalizeMessageContentParts(targetMessage.content);
  nextMessages[targetIndex] = {
    ...targetMessage,
    content: [...imageParts, ...existingParts],
  };

  return nextMessages;
}

function buildNonImageFilePrompt(files) {
  const lines = [
    `用户上传了 ${files.length} 个文件，请结合文件内容回答问题。`,
    '如果文件信息不足，请明确说明。',
  ];

  files.forEach((file, index) => {
    lines.push(`文件 ${index + 1}: ${file.name}`);
    lines.push(`类型: ${file.type}`);
    if (file.fileId) {
      lines.push(`文件ID: ${file.fileId}`);
    }
    if (file.url) {
      lines.push(`地址: ${file.url}`);
    }
    if (file.content) {
      lines.push('文件内容:');
      lines.push(file.content);
      if (file.content.length > env.maxFileContentLength) {
        lines.push(`(内容已截断，原始长度 ${file.content.length} 字符)`);
      }
    }
    if (file.note) {
      lines.push(`备注: ${file.note}`);
    }
  });

  return lines.join('\n');
}

async function processMessagesWithFiles(body, modelConfig) {
  const inlineFiles = body.files;
  const fileIds = body.fileIds;
  const hasInlineFiles = inlineFiles !== undefined && inlineFiles !== null;
  const hasFileIds = fileIds !== undefined && fileIds !== null;

  if (hasInlineFiles && !Array.isArray(inlineFiles)) {
    throw createHttpError(400, 'files 必须为数组');
  }
  if (hasFileIds && !Array.isArray(fileIds)) {
    throw createHttpError(400, 'fileIds 必须为数组');
  }

  const hasEffectiveFiles = (hasInlineFiles && inlineFiles.length > 0)
    || (hasFileIds && fileIds.length > 0);

  if (!hasEffectiveFiles) {
    return {
      messages: body.messages,
      consumedFileIds: [],
    };
  }

  if (!modelConfig.supportsFileUpload) {
    throw createHttpError(400, `模型 ${modelConfig.id} 不支持文件上传`);
  }

  const normalizedFiles = [];
  const consumedFileIds = [];

  if (hasInlineFiles) {
    normalizedFiles.push(...normalizeInlineFiles(inlineFiles));
  }
  if (hasFileIds) {
    const filesFromIds = await normalizeFilesFromIds(fileIds);
    normalizedFiles.push(...filesFromIds);
    consumedFileIds.push(...filesFromIds.map((item) => item.fileId).filter(Boolean));
  }

  if (normalizedFiles.length > env.maxFileUploadCount) {
    throw createHttpError(400, `单次最多上传 ${env.maxFileUploadCount} 个文件`);
  }

  const visionEnabled = supportsVisionMessages(modelConfig);
  const imageFiles = visionEnabled
    ? normalizedFiles.filter((file) => file.isImage && file.url)
    : [];
  const promptFiles = normalizedFiles.filter((file) => !(visionEnabled && file.isImage && file.url));
  let nextMessages = body.messages;

  if (imageFiles.length > 0) {
    nextMessages = injectImageFilesIntoMessages(nextMessages, imageFiles);
  }

  if (promptFiles.length === 0) {
    return {
      messages: nextMessages,
      consumedFileIds,
    };
  }

  return {
    messages: [
      {
        role: 'system',
        content: buildNonImageFilePrompt(promptFiles),
      },
      ...nextMessages,
    ],
    consumedFileIds,
  };
}

module.exports = {
  processMessagesWithFiles,
};
