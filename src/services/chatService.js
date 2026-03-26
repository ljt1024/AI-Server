const { MODEL_CATALOG, MODEL_INDEX, PROVIDER_CONFIG } = require('../config/models');
const { getHttpStatusCode, sendChatError, sendJsonError } = require('../utils/http');
const { logError, logInfo, safeSerialize } = require('../utils/logger');
const { deleteUploadedFilesByIds } = require('./fileService');
const { processMessagesWithFiles } = require('./chatContextService');
const { createChatModelInvocation } = require('./langchain/clientFactory');
const { convertOpenAIMessagesToLangChain } = require('./langchain/messageTransformer');
const {
  buildChatCompletionResponse,
  buildChatCompletionStreamChunk,
  buildChatCompletionStreamTerminationChunks,
  createChatCompletionStreamState,
  writeSseData,
  writeSseDone,
  writeSseError,
} = require('./langchain/openaiCompat');

async function cleanupUploadedFiles(requestId, modelConfig, consumedFileIds) {
  if (!Array.isArray(consumedFileIds) || consumedFileIds.length === 0) {
    return;
  }

  try {
    await deleteUploadedFilesByIds(consumedFileIds);
  } catch (cleanupError) {
    logError('chat.proxy.cleanup_failed', {
      requestId,
      provider: modelConfig.provider,
      model: modelConfig.id,
      fileIds: consumedFileIds,
      message: cleanupError.message,
    });
  }
}

async function proxyStreamChatCompletion(req, res, modelConfig, invocation, messages) {
  const streamState = createChatCompletionStreamState(modelConfig.id);
  const abortController = new AbortController();
  let streamFinished = false;
  let clientClosed = false;

  const handleClose = () => {
    clientClosed = true;
    if (!streamFinished) {
      abortController.abort();
    }
  };

  res.on('close', handleClose);

  try {
    const stream = await invocation.model.stream(messages, {
      ...invocation.callOptions,
      signal: abortController.signal,
    });

    for await (const chunk of stream) {
      const payload = buildChatCompletionStreamChunk(streamState, chunk);
      if (payload) {
        writeSseData(res, payload);
      }
    }

    const terminationPayloads = buildChatCompletionStreamTerminationChunks(streamState, {
      includeUsage: Boolean(invocation.callOptions.stream_options?.include_usage),
    });

    terminationPayloads.forEach((payload) => {
      writeSseData(res, payload);
    });

    streamFinished = true;
    writeSseDone(res);
    if (!res.writableEnded && !res.destroyed) {
      res.end();
    }
  } catch (error) {
    if (abortController.signal.aborted || clientClosed) {
      return;
    }
    throw error;
  } finally {
    res.off('close', handleClose);
  }
}

async function proxyChatCompletions(req, res, forceModel) {
  const requestBody = req.body || {};
  const modelId = forceModel || requestBody.model;
  const stream = typeof requestBody.stream === 'boolean' ? requestBody.stream : true;

  if (!modelId) {
    return res.status(400).json({ code: 400, msg: 'model 不能为空' });
  }
  if (!Array.isArray(requestBody.messages) || requestBody.messages.length === 0) {
    return res.status(400).json({ code: 400, msg: 'messages 不能为空' });
  }

  const modelConfig = MODEL_INDEX.get(modelId);
  if (!modelConfig) {
    return res.status(400).json({
      code: 400,
      msg: `不支持的模型: ${modelId}`,
      data: MODEL_CATALOG.map((item) => item.id),
    });
  }

  const provider = PROVIDER_CONFIG[modelConfig.provider];
  if (!provider || !provider.apiKey) {
    return res.status(500).json({
      code: 500,
      msg: `${modelConfig.provider} API Key 未配置`,
    });
  }

  let consumedFileIds = [];

  try {
    const processed = await processMessagesWithFiles(requestBody, modelConfig);
    consumedFileIds = processed.consumedFileIds;
    const messages = convertOpenAIMessagesToLangChain(processed.messages);
    const invocation = createChatModelInvocation(requestBody, modelConfig, stream);

    logInfo('chat.proxy.request', {
      requestId: req.requestId,
      provider: modelConfig.provider,
      model: modelConfig.id,
      implementation: 'langchain',
      stream,
      messageCount: Array.isArray(messages) ? messages.length : 0,
      fileCount: (Array.isArray(requestBody.files) ? requestBody.files.length : 0)
        + (Array.isArray(requestBody.fileIds) ? requestBody.fileIds.length : 0),
      thinking: invocation.thinking,
    });

    if (stream) {
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      if (typeof res.flushHeaders === 'function') {
        res.flushHeaders();
      }
    }

    if (stream) {
      await proxyStreamChatCompletion(req, res, modelConfig, invocation, messages);
      await cleanupUploadedFiles(req.requestId, modelConfig, consumedFileIds);
      consumedFileIds = [];
      logInfo('chat.proxy.success', {
        requestId: req.requestId,
        provider: modelConfig.provider,
        model: modelConfig.id,
        mode: 'stream',
      });
      return;
    }

    const responseMessage = await invocation.model.invoke(messages, invocation.callOptions);
    await cleanupUploadedFiles(req.requestId, modelConfig, consumedFileIds);
    consumedFileIds = [];
    logInfo('chat.proxy.success', {
      requestId: req.requestId,
      provider: modelConfig.provider,
      model: modelConfig.id,
      mode: 'invoke',
    });
    return res.status(200).json(buildChatCompletionResponse({
      model: modelConfig.id,
      message: responseMessage,
    }));
  } catch (error) {
    await cleanupUploadedFiles(req.requestId, modelConfig, consumedFileIds);
    logError('chat.proxy.error', {
      requestId: req.requestId,
      provider: modelConfig.provider,
      model: modelConfig.id,
      implementation: 'langchain',
      stream,
      status: getHttpStatusCode(error),
      upstreamStatus: error.response?.status ?? error.status,
      message: error.message,
      upstreamData: safeSerialize(error.response?.data || error.error || error.cause),
    });

    if (stream && res.headersSent) {
      writeSseError(res, {
        code: getHttpStatusCode(error),
        message: error.message || 'Server Error',
        requestId: req.requestId,
      });
      writeSseDone(res);
      if (!res.writableEnded && !res.destroyed) {
        res.end();
      }
      return;
    }

    if (error.status || error.statusCode) {
      return sendJsonError(res, error);
    }

    return sendChatError(res, error);
  }
}

module.exports = {
  proxyChatCompletions,
};
