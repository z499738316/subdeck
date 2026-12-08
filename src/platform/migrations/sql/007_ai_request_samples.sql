-- AI 请求采样（4.11.0）：只新增一张脱敏摘要表与索引，不改旧表、不改旧迁移。
-- 白名单字段：请求 ID、聚合/资源名称与 id、客户端/上游 model、协议/端点/传输方式、
-- 候选与尝试次数、上游/客户端状态、响应类型、用量来源、延迟、四个 token 数、
-- 请求计数摘要、stop_reason、错误类别/上游错误状态/流式错误/中断阶段。
-- 禁止列：prompt/messages/system/tools/正文/SSE/媒体字节、Authorization/Cookie、
-- 访问密钥、上游 key（id/名称/掩码/密文）、IP、User-Agent、上游 URL/host/path/query。
-- 枚举列全部 CHECK 约束；数值列非负并夹取上限；不存 JSON 原文列。
-- 回退到 4.10.0 必须同时恢复发布前 subdeck.db 与 secret.key（旧镜像遇到未知迁移会 fail-fast）。

CREATE TABLE IF NOT EXISTS ai_request_samples (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at            TEXT NOT NULL,
  request_id            TEXT NOT NULL DEFAULT '',
  aggregate_id          INTEGER NOT NULL DEFAULT 0 CHECK (aggregate_id >= 0),
  aggregate_name        TEXT NOT NULL DEFAULT '',
  resource_id           INTEGER NOT NULL DEFAULT 0 CHECK (resource_id >= 0),
  resource_name         TEXT NOT NULL DEFAULT '',
  client_model          TEXT NOT NULL DEFAULT '',
  upstream_model        TEXT NOT NULL DEFAULT '',
  protocol              TEXT NOT NULL DEFAULT ''
                          CHECK (protocol IN ('', 'anthropic', 'openai')),
  endpoint_type         TEXT NOT NULL DEFAULT ''
                          CHECK (endpoint_type IN ('', 'messages', 'chat', 'responses',
                            'embeddings', 'rerank', 'tts', 'asr', 'image', 'video', 'moderation')),
  is_stream             INTEGER NOT NULL DEFAULT 0 CHECK (is_stream IN (0, 1)),
  candidate_index       INTEGER NOT NULL DEFAULT 0 CHECK (candidate_index BETWEEN 0 AND 999),
  attempts              INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 999),
  upstream_status       INTEGER NOT NULL DEFAULT 0 CHECK (upstream_status BETWEEN 0 AND 999),
  client_status         INTEGER NOT NULL DEFAULT 0 CHECK (client_status BETWEEN 0 AND 999),
  response_type         TEXT NOT NULL DEFAULT ''
                          CHECK (response_type IN ('', 'json', 'sse', 'binary')),
  usage_source          TEXT NOT NULL DEFAULT ''
                          CHECK (usage_source IN ('', 'upstream', 'estimated')),
  first_byte_ms         INTEGER NOT NULL DEFAULT 0 CHECK (first_byte_ms BETWEEN 0 AND 86400000),
  duration_ms           INTEGER NOT NULL DEFAULT 0 CHECK (duration_ms BETWEEN 0 AND 86400000),
  input_tokens          INTEGER NOT NULL DEFAULT 0 CHECK (input_tokens BETWEEN 0 AND 1000000000000),
  output_tokens         INTEGER NOT NULL DEFAULT 0 CHECK (output_tokens BETWEEN 0 AND 1000000000000),
  cache_read_tokens     INTEGER NOT NULL DEFAULT 0 CHECK (cache_read_tokens BETWEEN 0 AND 1000000000000),
  cache_write_tokens    INTEGER NOT NULL DEFAULT 0 CHECK (cache_write_tokens BETWEEN 0 AND 1000000000000),
  message_count         INTEGER NOT NULL DEFAULT 0 CHECK (message_count BETWEEN 0 AND 100000),
  has_system            INTEGER NOT NULL DEFAULT 0 CHECK (has_system IN (0, 1)),
  tool_count            INTEGER NOT NULL DEFAULT 0 CHECK (tool_count BETWEEN 0 AND 10000),
  max_tokens            INTEGER NOT NULL DEFAULT 0 CHECK (max_tokens BETWEEN 0 AND 1000000000000),
  stop_reason           TEXT NOT NULL DEFAULT ''
                          CHECK (stop_reason IN ('', 'end_turn', 'max_tokens', 'stop_sequence',
                            'tool_use', 'stop', 'length', 'content_filter', 'other')),
  error_category        TEXT NOT NULL DEFAULT 'none'
                          CHECK (error_category IN ('none', 'stream_mid_error',
                            'upstream_rate_limited', 'upstream_rejected', 'upstream_auth_address',
                            'upstream_unavailable', 'gateway_internal', 'client_abort')),
  upstream_error_status INTEGER NOT NULL DEFAULT 0 CHECK (upstream_error_status BETWEEN 0 AND 999),
  stream_error          INTEGER NOT NULL DEFAULT 0 CHECK (stream_error IN (0, 1)),
  abort_stage           TEXT NOT NULL DEFAULT ''
                          CHECK (abort_stage IN ('', 'pre_upstream', 'awaiting_upstream_headers',
                            'upstream_responded', 'streaming', 'writing_response', 'unknown'))
);

CREATE INDEX IF NOT EXISTS idx_ai_request_samples_created
  ON ai_request_samples(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_ai_request_samples_request
  ON ai_request_samples(request_id);
