const { randomUUID } = require('crypto');

function createCompletionId() {
  return `chatcmpl-${randomUUID().replace(/-/g, '')}`;
}

function resolveTimestamp() {
  return Math.floor(Date.now() / 1000);
}

function extractTextContent(content) {
  if (typeof content === 'string') {
    return content;
  }

  if (!Array.isArray(content)) {
    return '';
  }

  return content.map((part) => {
    if (typeof part === 'string') {
      return part;
    }
    if (!part || typeof part !== 'object') {
      return '';
    }
    if (typeof part.text === 'string') {
      return part.text;
    }
    if (part.type === 'text' && typeof part.text === 'string') {
      return part.text;
    }
    if (part.type === 'input_text' && typeof part.text === 'string') {
      return part.text;
    }
    if (part.type === 'output_text' && typeof part.text === 'string') {
      return part.text;
    }
    return '';
  }).join('');
}

function normalizeUsage(usageMetadata, responseMetadata) {
  if (usageMetadata && typeof usageMetadata === 'object') {
    return {
      prompt_tokens: usageMetadata.input_tokens ?? 0,
      completion_tokens: usageMetadata.output_tokens ?? 0,
      total_tokens: usageMetadata.total_tokens ?? 0,
    };
  }

  const rawUsage = responseMetadata?.usage || responseMetadata?.tokenUsage;
  if (!rawUsage || typeof rawUsage !== 'object') {
    return undefined;
  }

  const promptTokens = rawUsage.prompt_tokens ?? rawUsage.promptTokens ?? 0;
  const completionTokens = rawUsage.completion_tokens ?? rawUsage.completionTokens ?? 0;
  const totalTokens = rawUsage.total_tokens ?? rawUsage.totalTokens ?? (promptTokens + completionTokens);

  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: totalTokens,
  };
}

function stringifyToolCallArgs(args) {
  if (typeof args === 'string') {
    return args;
  }

  try {
    return JSON.stringify(args ?? {});
  } catch (error) {
    return '{}';
  }
}

function convertToolCallsToOpenAI(toolCalls) {
  if (!Array.isArray(toolCalls) || toolCalls.length === 0) {
    return undefined;
  }

  return toolCalls.map((toolCall, index) => ({
    id: toolCall.id || `call_${index + 1}`,
    type: 'function',
    function: {
      name: toolCall.name || '',
      arguments: stringifyToolCallArgs(toolCall.args),
    },
  }));
}

function convertToolCallChunksToOpenAI(toolCallChunks) {
  if (!Array.isArray(toolCallChunks) || toolCallChunks.length === 0) {
    return undefined;
  }

  return toolCallChunks.map((toolCallChunk, index) => {
    const chunk = {
      index: Number.isInteger(toolCallChunk.index) ? toolCallChunk.index : index,
    };

    if (toolCallChunk.id) {
      chunk.id = toolCallChunk.id;
    }

    if (toolCallChunk.name || toolCallChunk.args !== undefined) {
      chunk.type = 'function';
      chunk.function = {};

      if (toolCallChunk.name) {
        chunk.function.name = toolCallChunk.name;
      }
      if (toolCallChunk.args !== undefined) {
        chunk.function.arguments = stringifyToolCallArgs(toolCallChunk.args);
      }
    }

    return chunk;
  });
}

function resolveFinishReason(responseMetadata, toolCalls) {
  if (!responseMetadata || typeof responseMetadata !== 'object') {
    return toolCalls ? 'tool_calls' : 'stop';
  }

  return responseMetadata.finish_reason
    || responseMetadata.finishReason
    || responseMetadata.stop_reason
    || (toolCalls ? 'tool_calls' : 'stop');
}

function buildAssistantMessage(message) {
  const toolCalls = convertToolCallsToOpenAI(message.tool_calls);
  const content = extractTextContent(message.content);
  const assistantMessage = {
    role: 'assistant',
    content: content || (toolCalls ? null : ''),
  };

  if (toolCalls) {
    assistantMessage.tool_calls = toolCalls;
  }

  return assistantMessage;
}

function buildChatCompletionResponse({ model, message }) {
  const usage = normalizeUsage(message.usage_metadata, message.response_metadata);
  const toolCalls = Array.isArray(message.tool_calls) && message.tool_calls.length > 0;

  return {
    id: message.id || createCompletionId(),
    object: 'chat.completion',
    created: resolveTimestamp(),
    model,
    choices: [
      {
        index: 0,
        message: buildAssistantMessage(message),
        finish_reason: resolveFinishReason(message.response_metadata, toolCalls),
      },
    ],
    ...(usage ? { usage } : {}),
    ...(message.response_metadata?.system_fingerprint
      ? { system_fingerprint: message.response_metadata.system_fingerprint }
      : {}),
  };
}

function createChatCompletionStreamState(model) {
  return {
    id: createCompletionId(),
    created: resolveTimestamp(),
    model,
    roleSent: false,
    finishReasonSent: false,
    sawToolCall: false,
    usage: undefined,
  };
}

function buildChatCompletionStreamChunk(state, chunk) {
  const delta = {};

  if (!state.roleSent) {
    delta.role = 'assistant';
    state.roleSent = true;
  }

  const content = extractTextContent(chunk.content);
  if (content) {
    delta.content = content;
  }

  const toolCalls = convertToolCallChunksToOpenAI(chunk.tool_call_chunks);
  if (toolCalls) {
    delta.tool_calls = toolCalls;
    state.sawToolCall = true;
  }

  const usage = normalizeUsage(chunk.usage_metadata, chunk.response_metadata);
  if (usage) {
    state.usage = usage;
  }

  const finishReason = chunk.response_metadata?.finish_reason ?? null;
  if (finishReason !== null) {
    state.finishReasonSent = true;
  }

  if (Object.keys(delta).length === 0 && finishReason === null) {
    return null;
  }

  return {
    id: state.id,
    object: 'chat.completion.chunk',
    created: state.created,
    model: state.model,
    choices: [
      {
        index: 0,
        delta,
        finish_reason: finishReason,
      },
    ],
  };
}

function buildChatCompletionStreamTerminationChunks(state, options = {}) {
  const payloads = [];

  if (!state.finishReasonSent) {
    payloads.push({
      id: state.id,
      object: 'chat.completion.chunk',
      created: state.created,
      model: state.model,
      choices: [
        {
          index: 0,
          delta: {},
          finish_reason: state.sawToolCall ? 'tool_calls' : 'stop',
        },
      ],
    });
  }

  if (options.includeUsage && state.usage) {
    payloads.push({
      id: state.id,
      object: 'chat.completion.chunk',
      created: state.created,
      model: state.model,
      choices: [],
      usage: state.usage,
    });
  }

  return payloads;
}

function writeSseData(res, payload) {
  if (res.writableEnded || res.destroyed) {
    return;
  }

  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

function writeSseDone(res) {
  if (res.writableEnded || res.destroyed) {
    return;
  }

  res.write('data: [DONE]\n\n');
}

function writeSseError(res, errorPayload) {
  writeSseData(res, {
    error: errorPayload,
  });
}

module.exports = {
  buildChatCompletionResponse,
  buildChatCompletionStreamChunk,
  buildChatCompletionStreamTerminationChunks,
  createChatCompletionStreamState,
  writeSseData,
  writeSseDone,
  writeSseError,
};
