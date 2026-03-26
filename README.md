# AI-Server

一个面向客户端的轻量级 AI 对话代理服务，基于 LangChain 重构聊天主链路，统一封装 DeepSeek 和 Qwen 的聊天接口，并补齐模型列表、文件上传、分享接口、请求日志等服务端能力。

适合这样的场景：

- 客户端希望只对接一套 `/api` 接口，而不是分别适配多家模型供应商
- 需要在服务端集中管理 API Key、模型能力、文件上传和错误日志
- 需要兼容不同厂商的“深度思考”参数差异

## Features

- 统一的 OpenAI 风格聊天入口：`/api/chat/completions`
- 同时支持 DeepSeek 和 Qwen
- 基于 LangChain `ChatOpenAI` 统一封装多家 OpenAI-compatible 模型
- 自动兼容思考参数：
  - Qwen 使用 `enable_thinking`
  - DeepSeek 使用 `thinking`
  - 客户端可统一传 `thinking`
- 支持流式输出
- 将 LangChain 输出适配为 OpenAI 风格的普通响应和 SSE chunk
- 支持文件上传和 `fileId` 引用
- 支持图片消息注入和文本文件内容注入
- 提供模型列表接口
- 提供简单的聊天分享接口
- 内置请求级 `requestId` 和结构化日志，便于排查上游 4xx/5xx

## Supported Models

当前内置模型如下：

| Model | Provider | Stream | Thinking | File Upload | Vision |
| --- | --- | --- | --- | --- | --- |
| `deepseek-chat` | DeepSeek | Yes | Yes | No | No |
| `deepseek-reasoner` | DeepSeek | Yes | Yes | No | No |
| `qwen-turbo` | Qwen | Yes | Yes | No | No |
| `qwen3.5-plus` | Qwen | Yes | Yes | Yes | Yes |
| `qwen-max` | Qwen | Yes | No | No | No |

说明：

- `/api/chat/completions` 可按 `model` 动态选择模型
- `/api/deepseek/chat` 会固定走 `deepseek-reasoner`
- 文件上传能力目前只对支持文件的模型生效，当前为 `qwen3.5-plus`

## API Overview

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/models` | 获取可用模型列表 |
| `POST` | `/api/chat/completions` | 统一聊天接口 |
| `POST` | `/api/deepseek/chat` | 固定使用 `deepseek-reasoner` 的快捷接口 |
| `POST` | `/api/files/upload` | 上传文件并返回 `fileId` 与可访问地址 |
| `POST` | `/api/chat/shareCreate` | 创建分享内容 |
| `POST` | `/api/chat/shareMsg` | 根据 `id` 读取分享内容 |

## Project Structure

```text
.
├── app.js
├── src
│   ├── app.js
│   ├── server.js
│   ├── config
│   │   ├── env.js
│   │   └── models.js
│   ├── routes
│   │   ├── chatRoutes.js
│   │   ├── fileRoutes.js
│   │   ├── modelRoutes.js
│   │   └── shareRoutes.js
│   ├── services
│   │   ├── chatContextService.js
│   │   ├── chatService.js
│   │   ├── fileService.js
│   │   ├── shareService.js
│   │   └── langchain
│   │       ├── clientFactory.js
│   │       ├── messageTransformer.js
│   │       └── openaiCompat.js
│   └── utils
│       ├── http.js
│       ├── logger.js
│       └── upload.js
└── local_storage
```

## Architecture

- `chatService.js`：聊天入口编排，负责模型选择、日志、清理和错误处理
- `chatContextService.js`：文件上下文处理，包括图片注入和文本文件提示词拼装
- `services/langchain/clientFactory.js`：按 provider 构建 LangChain `ChatOpenAI`
- `services/langchain/messageTransformer.js`：把 OpenAI 风格消息转换为 LangChain 消息对象
- `services/langchain/openaiCompat.js`：把 LangChain 输出重新适配成 OpenAI 风格 JSON / SSE

## Quick Start

### 1. Install

```bash
npm install
```

### 2. Configure

在项目根目录创建 `.env`：

```env
PORT=3001

DEEPSEEK_API_KEY=your_deepseek_api_key
DASHSCOPE_API_KEY=your_qwen_api_key

MAX_UPLOAD_FILE_SIZE_BYTES=20971520
MAX_FILE_UPLOAD_COUNT=10
MAX_FILE_CONTENT_LENGTH=12000
OSS_SIGNED_URL_EXPIRES_SECONDS=1800

OSS_REGION=oss-cn-hangzhou
OSS_BUCKET=your_bucket
OSS_ACCESS_KEY_ID=your_access_key_id
OSS_ACCESS_KEY_SECRET=your_access_key_secret
OSS_ENDPOINT=
OSS_SECURE=true
OSS_PREFIX=uploads
```

说明：

- 只用 DeepSeek 时，可只配置 `DEEPSEEK_API_KEY`
- 只用 Qwen 时，可只配置 `DASHSCOPE_API_KEY` 或 `QWEN_API_KEY`
- 如果不使用上传接口，可以先不配置 OSS
- 使用 `/api/files/upload` 时，OSS 为必填

### 3. Run

```bash
npm run start
```

默认启动地址：

```text
http://localhost:3001
```

## Usage

### 获取模型列表

```bash
curl http://localhost:3001/api/models
```

### 发起普通对话

```bash
curl -X POST http://localhost:3001/api/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "deepseek-chat",
    "stream": false,
    "messages": [
      { "role": "user", "content": "介绍一下你自己" }
    ]
  }'
```

### 开启深度思考

客户端统一传 `thinking` 即可，服务端会根据 provider 自动转换。

```bash
curl -X POST http://localhost:3001/api/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "deepseek-reasoner",
    "stream": false,
    "thinking": true,
    "messages": [
      { "role": "user", "content": "请分步骤分析这个问题" }
    ]
  }'
```

兼容规则：

- 当模型为 Qwen 时，服务端会转为 `enable_thinking`
- 当模型为 DeepSeek 时，服务端会转为 `thinking: { "type": "enabled" }`
- 旧客户端如果仍传 `enable_thinking`，Qwen 侧仍可兼容

### 上传文件

支持 `application/json`、`multipart/form-data` 和原始二进制上传。

JSON 示例：

```bash
curl -X POST http://localhost:3001/api/files/upload \
  -H "Content-Type: application/json" \
  -d '{
    "fileName": "notes.txt",
    "mimeType": "text/plain",
    "content": "这是一段测试内容"
  }'
```

返回结果中会包含：

- `fileId`
- `url`
- `urlExpiresAt`
- `createdAt`

### 在对话中引用已上传文件

```bash
curl -X POST http://localhost:3001/api/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "qwen3.5-plus",
    "stream": false,
    "messages": [
      { "role": "user", "content": "总结文件内容" }
    ],
    "fileIds": ["your-file-id"]
  }'
```

文件处理规则：

- 图片文件：会作为图片消息注入模型上下文
- 文本文件：会读取正文并注入系统提示词
- 二进制非文本文件：仅传递元信息，不提取正文

## Logging

服务启动后会输出 JSON 结构化日志，主要包括：

- `request.start`
- `request.finish`
- `chat.proxy.request`
- `chat.proxy.success`
- `chat.proxy.error`

每个请求都会带上 `X-Request-Id`，方便按请求链路排查问题。

日志中默认记录：

- 请求路径
- 模型名
- provider
- 状态码
- 耗时
- 上游返回的裁剪版错误信息

默认不会记录：

- API Key
- 完整消息正文

## Error Handling

常见错误包括：

- `400`: 请求参数错误、模型不支持、`thinking` 参数格式不合法
- `500`: 服务端配置缺失，例如 API Key 未配置
- `502`: 上游模型接口或 OSS 调用失败

如果对接异常，优先检查：

1. 返回头中的 `X-Request-Id`
2. 服务端 `chat.proxy.error` 日志
3. `.env` 中的模型和 OSS 配置

## Share API Notes

`/api/chat/shareCreate` 和 `/api/chat/shareMsg` 当前为轻量实现：

- 数据保存在内存中
- 服务重启后不会保留
- 更适合作为本地开发或简单演示能力

如果要用于生产环境，建议替换为数据库或持久化存储。

## Tech Stack

- Node.js
- Express
- Axios
- Aliyun OSS SDK
- dotenv

## License

当前仓库未声明 License。如需开源发布，建议补充 `LICENSE` 文件。
