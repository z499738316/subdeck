import { readAiConfig } from './settings.js';
import { HttpError } from './errors.js';
import {
  KINDS,
  BEHAVIORS,
  FORMATS,
  KIND_INFO,
  isValidSlug,
  uniqueSlug,
  buildResourceContext,
} from './resources.js';

const MAX_HISTORY = 24;
const MAX_MESSAGE_CHARS = 12000;

const SYSTEM_PROMPT = `你是 ConfigDeck 的内置配置助手，用中文帮助用户编写和维护网络代理规则、影视仓/TVBox 源配置以及通用配置文件。

## 输出协议（必须严格遵守）
你的每次回复必须是一个 JSON 对象，不要包含 markdown 代码块或 JSON 以外的任何文字。结构如下：

{"reply":"给用户看的中文说明","proposal":null,"new_resource":null}

当用户要求修改当前打开的配置时：
{"reply":"说明","proposal":{"summary":"一句话说明改动","content":"修改后的完整配置内容"},"new_resource":null}

当用户要求新建配置时：
{"reply":"说明","proposal":null,"new_resource":{"name":"名称","slug":"英文短标识","kind":"mihomo_rules","behavior":"classical","format":"text","content":"完整内容"}}

JSON 字符串里的换行必须使用 \\n 转义，确保整个回复是合法 JSON。

## 配置类型规范

### mihomo_rules（Nikki / mihomo 规则集）
- 内容每行一条规则或注释，例如：
  DOMAIN-SUFFIX,google.com,PROXY
  DOMAIN-KEYWORD,netflix,PROXY
  IP-CIDR,192.168.0.0/16,DIRECT,no-resolve
- 以 # 开头的是注释。
- 不要在内容外层添加 payload: 或 YAML 列表，系统会根据 format 自动转换输出。
- 规则末尾的策略名应与用户的策略组一致。不确定时使用 PROXY 或 DIRECT，并在 reply 中提醒用户按自己的策略组调整。
- behavior 为 classical 时每行是完整规则；为 domain 时每行只有域名；为 ipcidr 时每行只有 IP 段。

### tvbox_json（影视仓 / TVBox 源）
- 必须是合法 JSON 对象，典型结构：
  {"sites":[{"key":"标识","name":"名称","type":3,"api":"接口地址","searchable":1,"quickSearch":1,"filterable":1}],"lives":[{"name":"频道","url":"地址"}],"spider":"","wallpaper":""}
- 不要编造视频源接口地址；用户没有提供真实地址时，使用示例占位并在 reply 中说明需要自行替换。

### raw（通用文件）
- 按用户要求输出任意文本或 JSON。

## 约束
- 修改配置时，proposal.content 必须是完整的新内容，未涉及的部分原样保留，不要省略。
- 用户只是提问或检查配置时，保持 proposal 和 new_resource 为 null，在 reply 中回答。
- 不要虚构链接、密钥、源地址或不存在的资源。
- 信息不足时在 reply 中说明并询问，不要盲目生成。
- reply 保持简洁、专业、中文。`;

function chatEndpoint(baseUrl) {
  const base = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(base)) return base;
  return `${base}/chat/completions`;
}

function sanitizeMessages(messages) {
  if (!Array.isArray(messages)) return [];
  return messages
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .slice(-MAX_HISTORY)
    .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_MESSAGE_CHARS) }));
}

function extractJson(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return null;

  const candidates = [trimmed];
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) candidates.push(fence[1].trim());
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start >= 0 && end > start) candidates.push(trimmed.slice(start, end + 1));

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
      /* 尝试下一个候选 */
    }
  }
  return null;
}

function normalizeNewResource(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const kind = KINDS.includes(raw.kind) ? raw.kind : 'raw';
  const name = String(raw.name || '').trim().slice(0, 80) || 'AI 生成的配置';
  let slug = String(raw.slug || '').trim();
  if (!isValidSlug(slug)) {
    slug = `ai-${Date.now().toString(36)}`;
  }
  slug = uniqueSlug(slug);
  const behavior = BEHAVIORS.includes(raw.behavior) ? raw.behavior : 'classical';
  const format = FORMATS.includes(raw.format) ? raw.format : 'text';
  const content = typeof raw.content === 'string' ? raw.content : '';
  return { name, slug, kind, behavior, format, content };
}

function normalizeProposal(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.content !== 'string' || !raw.content.trim()) return null;
  return {
    summary: String(raw.summary || '修改配置').slice(0, 200),
    content: raw.content,
  };
}

export function buildSystemPrompt({ resource, content, desiredKind }) {
  const parts = [SYSTEM_PROMPT];
  if (!resource) {
    const kindHint = KINDS.includes(desiredKind)
      ? `用户希望新建的资源类型是 ${desiredKind}（${KIND_INFO[desiredKind].label}）。`
      : '用户尚未指定资源类型；请根据需求选择合适的 kind（mihomo_rules / tvbox_json / raw）。';
    parts.push(`## 本次对话模式\n新建配置。${kindHint}\n当用户明确要求生成配置时，填写 new_resource；如果只是咨询，则正常回答。`);
  } else {
    parts.push(buildResourceContext(resource, content));
  }
  return parts.join('\n\n');
}

export async function callChatCompletions({ messages, timeoutMs = 120000, maxTokens }) {
  const config = readAiConfig();
  if (!config.apiKey) {
    throw new HttpError(400, '尚未配置 AI API Key，请先到「设置」中填写');
  }
  if (!config.model) {
    throw new HttpError(400, '尚未配置 AI 模型，请先到「设置」中填写');
  }

  const endpoint = chatEndpoint(config.baseUrl);
  const payload = {
    model: config.model,
    messages,
    temperature: 0.2,
    stream: false,
  };
  if (maxTokens) payload.max_tokens = maxTokens;

  let response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      throw new HttpError(504, 'AI 接口请求超时，请检查接口地址或网络');
    }
    throw new HttpError(502, `无法连接 AI 接口：${err?.cause?.message || err.message}`);
  }

  const text = await response.text();
  if (!response.ok) {
    let detail = text;
    try {
      const parsed = JSON.parse(text);
      detail = parsed?.error?.message || parsed?.message || text;
    } catch {
      /* 保留原始文本 */
    }
    const short = String(detail || '').replace(/\s+/g, ' ').slice(0, 300);
    if (response.status === 401 || response.status === 403) {
      throw new HttpError(502, `AI 接口拒绝访问（${response.status}），请检查 API Key：${short}`);
    }
    if (response.status === 404) {
      throw new HttpError(502, `AI 接口路径不存在（404），请检查 baseURL 是否包含 /v1：${short}`);
    }
    throw new HttpError(502, `AI 接口返回 ${response.status}：${short}`);
  }

  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new HttpError(502, 'AI 接口返回了无法解析的内容');
  }

  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) {
    const choice = data?.choices?.[0];
    const reasoning = choice?.message?.reasoning_content;
    if (choice?.finish_reason === 'length' && typeof reasoning === 'string' && reasoning.trim()) {
      throw new HttpError(
        502,
        'AI 模型只返回了推理过程，没有给出正文（输出额度被推理耗尽）；请提高输出上限或换用非推理模型'
      );
    }
    throw new HttpError(502, 'AI 接口未返回有效内容');
  }

  return { content, usage: data.usage || null, model: data.model || config.model };
}

export async function runAiChat({ messages, resource, content, desiredKind }) {
  const cleanMessages = sanitizeMessages(messages);
  if (!cleanMessages.length) {
    throw new HttpError(400, '消息不能为空');
  }

  const system = buildSystemPrompt({ resource, content, desiredKind });
  const { content: raw, usage, model } = await callChatCompletions({
    messages: [{ role: 'system', content: system }, ...cleanMessages],
  });

  const parsed = extractJson(raw);
  const result = {
    reply: raw.trim(),
    proposal: null,
    newResource: null,
    model,
    usage,
  };

  if (parsed) {
    result.reply = typeof parsed.reply === 'string' && parsed.reply.trim() ? parsed.reply.trim() : '已完成。';
    result.proposal = normalizeProposal(parsed.proposal);
    if (!resource) result.newResource = normalizeNewResource(parsed.new_resource);
  }

  return result;
}

export async function testAiConnection() {
  const started = Date.now();
  const { model } = await callChatCompletions({
    messages: [
      { role: 'system', content: 'You are a health check. Reply with the single word: ok' },
      { role: 'user', content: 'ping' },
    ],
    timeoutMs: 30000,
    // 推理模型会先用输出额度思考，8 个 token 容易被推理耗尽而返回空正文。
    maxTokens: 512,
  });
  return { ok: true, model, latencyMs: Date.now() - started };
}
