import { modelDispatcher } from './modelProxy.js';

// The model transport knows nothing about Electron or tool execution.
export const CHAT_URL = 'https://token.sensenova.cn/v1/chat/completions';
export const DEFAULT_MODEL = 'sensenova-6.9-flash';

function usageOf(raw) {
  if (!Number.isFinite(raw?.prompt_tokens) || !Number.isFinite(raw.completion_tokens)) return undefined;
  const cached = raw.prompt_tokens_details?.cached_tokens;
  if (!Number.isFinite(cached) || cached < 0 || cached > raw.prompt_tokens) {
    return { input_tokens: raw.prompt_tokens, output_tokens: raw.completion_tokens };
  }
  return {
    input_tokens: raw.prompt_tokens - cached,
    output_tokens: raw.completion_tokens,
    cache_read_input_tokens: cached,
  };
}

async function* readEvents(body) {
  const decoder = new TextDecoder();
  let pending = '';
  for await (const chunk of body) {
    pending += decoder.decode(chunk, { stream: true });
    const lines = pending.split('\n');
    pending = lines.pop();
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const value = line.slice(5).trim();
      if (value === '[DONE]') return;
      if (value) yield JSON.parse(value);
    }
  }
  const tail = (pending + decoder.decode()).trim();
  if (tail.startsWith('data:') && tail.slice(5).trim() !== '[DONE]') yield JSON.parse(tail.slice(5));
}

function providerError(status, retryAfter) {
  const message = {
    401: '请检查 API Key',
    403: '当前密钥无权使用该模型',
    404: '模型不可用，请更换模型',
    429: '模型繁忙或额度不足，请更换模型或稍后重试',
    400: '请求未被接受，请检查模型能力、附件和上下文长度',
  }[status] || '请求失败，请稍后重试';
  const error = new Error('SenseNova HTTP ' + status + ' · ' + message);
  // Only a rejected request is eligible. Never replay a partially read stream.
  if ([429, 502, 503, 504].includes(status)) {
    const seconds = Number(retryAfter);
    if (seconds >= 0 && seconds <= 10) error.retryAfterMs = Math.max(1000, seconds * 1000);
  }
  return error;
}

export async function complete({ apiKey, model, messages, tools, signal, onText, maxTokens, proxyUrl, fetchImpl = fetch }) {
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(180_000)]);
  let response;
  try {
    response = await fetchImpl(CHAT_URL, {
      method: 'POST',
      redirect: 'error',
      dispatcher: modelDispatcher(proxyUrl),
      signal: requestSignal,
      headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model, messages, tools: tools.length ? tools : undefined, max_tokens: maxTokens,
        stream: true, stream_options: { include_usage: true },
      }),
    });
  } catch (error) {
    requestSignal.throwIfAborted();
    if (!proxyUrl) throw error;
    throw new Error('通过代理连接模型失败，请检查代理服务、协议和端口。未尝试直连。');
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw providerError(response.status, response.headers.get('retry-after'));
  }
  const calls = new Map();
  const assistant = { role: 'assistant', content: '' };
  let finish;
  let usage;
  try {
    for await (const part of readEvents(response.body)) {
      signal.throwIfAborted();
      if (part.error) throw new Error('SenseNova 返回流式错误，请检查模型和额度');
      if (part.usage) usage = usageOf(part.usage);
      const choice = part.choices?.[0];
      if (!choice) continue;
      if (choice.finish_reason) finish = choice.finish_reason;
      const delta = choice.delta || {};
      if (typeof delta.content === 'string' && delta.content) {
        assistant.content += delta.content;
        onText(delta.content);
      }
      // Some providers require this field on tool continuations. It never
      // enters the renderer, the durable conversation, or subsequent turns.
      if (delta.reasoning_content) assistant.reasoning_content = (assistant.reasoning_content || '') + delta.reasoning_content;
      for (const fragment of delta.tool_calls || []) {
        const index = fragment.index ?? 0;
        const call = calls.get(index) || { id: '', type: 'function', function: { name: '', arguments: '' } };
        if (fragment.id) call.id = fragment.id;
        call.function.name += fragment.function?.name || '';
        call.function.arguments += fragment.function?.arguments || '';
        calls.set(index, call);
      }
    }
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error('无法解析模型输出流');
    throw error;
  }
  // Partial argument JSON must never be executed after a truncated response.
  if (finish === 'length') throw Object.assign(new Error('达到模型输出限制，请缩小任务范围'), { code: 'NEXUS_OUTPUT_LIMIT' });
  if (finish !== 'stop' && finish !== 'tool_calls') throw new Error('模型未完整返回，请重试');
  if (calls.size) {
    const ordered = [...calls].sort(([a], [b]) => a - b).map(([, call]) => call);
    if (finish !== 'tool_calls' || ordered.some(call => !call.id || !call.function.name)
        || new Set(ordered.map(call => call.id)).size !== ordered.length) {
      throw new Error('模型返回了不完整的工具调用');
    }
    assistant.tool_calls = ordered;
  } else if (!assistant.content.trim() || finish === 'tool_calls') {
    throw new Error('模型没有返回可使用的内容');
  }
  return { assistant, usage };
}
