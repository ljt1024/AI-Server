const {
  ChatMessage,
  FunctionMessage,
  ToolMessage,
  coerceMessageLikeToMessage,
} = require('@langchain/core/messages');
const { createHttpError } = require('../../utils/http');

function normalizeImageUrlPart(imageUrl, messageIndex, partIndex) {
  if (typeof imageUrl === 'string' && imageUrl.trim()) {
    return imageUrl.trim();
  }

  if (imageUrl && typeof imageUrl === 'object' && typeof imageUrl.url === 'string' && imageUrl.url.trim()) {
    return {
      url: imageUrl.url.trim(),
      ...(typeof imageUrl.detail === 'string' && imageUrl.detail.trim()
        ? { detail: imageUrl.detail.trim() }
        : {}),
    };
  }

  throw createHttpError(400, `messages[${messageIndex}].content[${partIndex}].image_url 格式无效`);
}

function normalizeMessageContentPart(part, messageIndex, partIndex) {
  if (!part || typeof part !== 'object') {
    throw createHttpError(400, `messages[${messageIndex}].content[${partIndex}] 格式无效`);
  }

  if (part.type === 'text') {
    if (typeof part.text !== 'string') {
      throw createHttpError(400, `messages[${messageIndex}].content[${partIndex}].text 必须为字符串`);
    }
    return {
      ...part,
      text: part.text,
    };
  }

  if (part.type === 'image_url') {
    return {
      ...part,
      image_url: normalizeImageUrlPart(part.image_url, messageIndex, partIndex),
    };
  }

  return { ...part };
}

function normalizeMessageContent(content, messageIndex) {
  if (typeof content === 'string') {
    return content;
  }

  if (Array.isArray(content)) {
    return content.map((part, partIndex) => normalizeMessageContentPart(part, messageIndex, partIndex));
  }

  if (content === null || content === undefined) {
    return '';
  }

  throw createHttpError(400, `messages[${messageIndex}].content 必须为字符串、数组或 null`);
}

function getAdditionalKwargs(message) {
  return message.additional_kwargs && typeof message.additional_kwargs === 'object'
    ? { ...message.additional_kwargs }
    : {};
}

function convertOpenAIMessageToLangChain(message, index) {
  if (!message || typeof message !== 'object') {
    throw createHttpError(400, `messages[${index}] 格式无效`);
  }

  const role = typeof message.role === 'string' && message.role.trim()
    ? message.role.trim()
    : '';

  if (!role) {
    throw createHttpError(400, `messages[${index}].role 不能为空`);
  }

  const content = normalizeMessageContent(message.content, index);
  const additional_kwargs = getAdditionalKwargs(message);

  if (role === 'assistant' && message.function_call !== undefined) {
    additional_kwargs.function_call = message.function_call;
  }
  if (role === 'assistant' && message.audio !== undefined) {
    additional_kwargs.audio = message.audio;
  }

  if (role === 'function') {
    const name = typeof message.name === 'string' && message.name.trim()
      ? message.name.trim()
      : '';

    if (!name) {
      throw createHttpError(400, `messages[${index}].name 不能为空`);
    }

    return new FunctionMessage({
      name,
      content,
      additional_kwargs,
    });
  }

  if (role === 'tool') {
    const toolCallId = typeof message.tool_call_id === 'string' && message.tool_call_id.trim()
      ? message.tool_call_id.trim()
      : '';

    if (!toolCallId) {
      throw createHttpError(400, `messages[${index}].tool_call_id 不能为空`);
    }

    return new ToolMessage({
      content,
      tool_call_id: toolCallId,
      ...(typeof message.name === 'string' && message.name.trim() ? { name: message.name.trim() } : {}),
      additional_kwargs,
    });
  }

  if (['system', 'developer', 'user', 'assistant'].includes(role)) {
    return coerceMessageLikeToMessage({
      role,
      content,
      ...(typeof message.name === 'string' && message.name.trim() ? { name: message.name.trim() } : {}),
      ...(message.tool_calls !== undefined ? { tool_calls: message.tool_calls } : {}),
      ...(Object.keys(additional_kwargs).length > 0 ? { additional_kwargs } : {}),
    });
  }

  return new ChatMessage({
    role,
    content,
    ...(typeof message.name === 'string' && message.name.trim() ? { name: message.name.trim() } : {}),
    ...(Object.keys(additional_kwargs).length > 0 ? { additional_kwargs } : {}),
  });
}

function convertOpenAIMessagesToLangChain(messages) {
  if (!Array.isArray(messages) || messages.length === 0) {
    throw createHttpError(400, 'messages 不能为空');
  }

  return messages.map((message, index) => convertOpenAIMessageToLangChain(message, index));
}

module.exports = {
  convertOpenAIMessagesToLangChain,
};
