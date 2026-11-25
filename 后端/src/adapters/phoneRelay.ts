import type {
  ChatAdapter,
  ChatEvent,
  ChatRequest,
  CompletionResult,
  StreamOptions,
  ToolCall,
  Usage,
} from './types.js';
import { toApiMessage } from './openaiCompatible.js';
import { phoneHub } from '../phoneControl/hub.js';

/**
 * 手机中转适配器（2026-11-25）。
 *
 * 场景：后端在阿里云国内节点，模型 API（如 api.dzzi.ai）被墙 / 不回包，
 * 但用户的手机网络能访问。这时把整次 chat/completions 请求交给 Android
 * 代理代发（`http` 命令），手机把响应原文回传，后端再解析成统一事件。
 *
 * 代价：非流式，要等手机把整段回复拿回来；换来的是「服务器不通也能用」。
 * 只在设置里手动打开「通过手机网络请求模型」时启用，避免影响正常线路。
 */
export function phoneRelayAdapter(config: { baseUrl: string; apiKey?: string }): ChatAdapter {
  const endpoint = `${config.baseUrl.replace(/\/+$/, '')}/chat/completions`;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
  };

  interface Parsed {
    content: string;
    reasoning: string;
    toolCalls?: ToolCall[];
    usage?: Usage;
  }

  async function call(req: ChatRequest, opts?: StreamOptions): Promise<Parsed> {
    const body = JSON.stringify({
      model: req.model,
      messages: req.messages.map(toApiMessage),
      stream: false,
      ...(req.tools && req.tools.length > 0 ? { tools: req.tools } : {}),
      ...(req.temperature != null ? { temperature: req.temperature } : {}),
      ...(req.maxTokens != null ? { max_tokens: req.maxTokens } : {}),
    });

    if (opts?.signal?.aborted) throw new Error('已取消');
    const res = await phoneHub.sendCommand(
      'http',
      { url: endpoint, method: 'POST', headers, body },
      { timeoutMs: 180_000 },
    );
    if (!res.ok) {
      if (res.error === 'PHONE_OFFLINE') throw new Error('手机代理不在线，先在 App 里启动手机代理');
      throw new Error(res.error || '手机中转失败');
    }

    let envelope: { status?: number; body?: string } = {};
    try {
      envelope = typeof res.data === 'string' ? JSON.parse(res.data) : (res.data as typeof envelope);
    } catch {
      throw new Error('手机中转返回格式不对');
    }
    const text = envelope.body ?? '';
    if ((envelope.status ?? 0) >= 400) {
      throw new Error(`模型服务错误 (${envelope.status})：${text.slice(0, 300)}`);
    }
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`模型服务返回的不是 JSON：${text.slice(0, 200)}`);
    }

    const msg = json?.choices?.[0]?.message ?? {};
    const usage: Usage | undefined = json?.usage
      ? {
          input: Number(json.usage.prompt_tokens) || 0,
          output: Number(json.usage.completion_tokens) || 0,
        }
      : undefined;
    return {
      content: typeof msg.content === 'string' ? msg.content : '',
      reasoning:
        typeof msg.reasoning_content === 'string'
          ? msg.reasoning_content
          : typeof msg.reasoning === 'string'
            ? msg.reasoning
            : '',
      toolCalls: Array.isArray(msg.tool_calls)
        ? (msg.tool_calls as ToolCall[]).filter((t) => t?.function?.name)
        : undefined,
      usage,
    };
  }

  return {
    async *stream(req: ChatRequest, opts?: StreamOptions): AsyncGenerator<ChatEvent> {
      yield { type: 'start' };
      try {
        const r = await call(req, opts);
        if (r.reasoning) yield { type: 'reasoning', content: r.reasoning };
        if (r.content) yield { type: 'delta', content: r.content };
        if (r.toolCalls?.length) yield { type: 'tool_calls', toolCalls: r.toolCalls };
        yield { type: 'done', usage: r.usage };
      } catch (e) {
        if (opts?.signal?.aborted) return;
        yield { type: 'error', code: 'server_error', message: `手机中转：${(e as Error).message}` };
      }
    },

    async complete(req: ChatRequest, opts?: StreamOptions): Promise<CompletionResult> {
      const r = await call(req, opts);
      return { content: r.content, usage: r.usage, toolCalls: r.toolCalls };
    },
  };
}
