/**
 * LLM 客户端 —— OpenAI 兼容接口，支持工具调用。
 *
 * 两个关键点（都是实测踩出来的）：
 *
 * 1. 推理模型的内容在 reasoning_content 里。
 *    例如本机的 deepseek-v4.1-flash，它返回
 *    { content: "", reasoning_content: "..." }。第一版只看 content，
 *    于是永远拿到空字符串。现在两个字段都读，且优先 content。
 *
 * 2. 工具调用是「真干活」的基础。
 *    助手不该硬编码"天气就调天气函数"，而应把能力作为工具交给模型，
 *    由模型决定调哪个、传什么参数。
 */

export type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: 'auto' | 'low' | 'high' } };

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | ChatContentPart[] | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
}

export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export interface ToolSpec {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

/**
 * DeepSeek V4 原生工具调用标记（DSML）兜底解析。
 *
 * 为什么需要：当网关没有把模型的工具调用正确转成 OpenAI `tool_calls` 时，
 * 模型会把调用意图以原生格式塞进 `content`：
 *
 *   <｜｜DSML｜｜ calls>
 *   <｜｜DSML｜｜ invoke name="mcp_dsh_search_dsh_search">
 *   <｜｜DSML｜｜ parameter name="query" string="true">今天黄金走势</｜｜DSML｜｜ parameter>
 *   </｜｜DSML｜｜ invoke>
 *   </｜｜DSML｜｜ calls>
 *
 * 典型触发场景：工具轮次用尽后不再传 tools，模型仍想调工具。
 * 若不解析，这段标记会被当成"最终回答"直接展示给用户。
 */
export function parseDsmlToolCalls(input: string): { toolCalls: ToolCall[]; cleanText: string } {
  const text = input ?? '';
  if (!text.includes('DSML')) return { toolCalls: [], cleanText: text };

  const toolCalls: ToolCall[] = [];
  // 兼容全角双竖线 `<｜｜DSML｜｜...>`、单竖线 `<｜DSML｜...>` 与半角 `<|DSML|...>`
  const BAR = '[｜|]{1,2}';
  const invokeRe = new RegExp(`<${BAR}DSML${BAR}\\s*invoke\\s+name="([^"]+)"[^>]*>([\\s\\S]*?)<\\/${BAR}DSML${BAR}\\s*invoke\\s*>`, 'g');
  const paramRe = new RegExp(`<${BAR}DSML${BAR}\\s*parameter\\s+name="([^"]+)"([^>]*)>([\\s\\S]*?)(?:<\\/${BAR}DSML${BAR}\\s*parameter\\s*>|\\/>)`, 'g');

  for (const m of text.matchAll(invokeRe)) {
    const name = m[1]?.trim();
    const body = m[2] ?? '';
    if (!name) continue;
    const args: Record<string, unknown> = {};
    for (const pm of body.matchAll(paramRe)) {
      const key = pm[1]?.trim();
      if (!key) continue;
      const rawValue = (pm[3] ?? '').trim();
      if (/\bstring="true"/.test(pm[2] ?? '')) {
        args[key] = rawValue;
      } else {
        try {
          args[key] = JSON.parse(rawValue);
        } catch {
          args[key] = rawValue;
        }
      }
    }
    toolCalls.push({
      id: `dsml_${toolCalls.length}_${Math.random().toString(36).slice(2, 6)}`,
      type: 'function',
      function: { name, arguments: JSON.stringify(args) },
    });
  }

  // 无论是否解析出合法调用，一律剥除所有 DSML 标记（含残缺块），绝不让乱码泄露给用户
  const cleanText = text
    .replace(new RegExp(`<${BAR}DSML${BAR}\\s*function_calls\\s*>[\\s\\S]*?<\\/${BAR}DSML${BAR}\\s*function_calls\\s*>`, 'g'), '')
    .replace(new RegExp(`<${BAR}DSML${BAR}\\s*calls\\s*>[\\s\\S]*?<\\/${BAR}DSML${BAR}\\s*calls\\s*>`, 'g'), '')
    .replace(new RegExp(`<${BAR}DSML${BAR}[\\s\\S]*?<\\/${BAR}DSML${BAR}\\s*(?:invoke|parameter|calls|function_calls)\\s*>`, 'g'), '')
    .replace(new RegExp(`<${BAR}DSML${BAR}[\\s\\S]*$`, 'g'), '')
    .replace(new RegExp(`<\\/?${BAR}DSML${BAR}[^>]*>`, 'g'), '')
    .trim();

  return { toolCalls, cleanText };
}

export interface CompleteOptions {
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  tools?: ToolSpec[];
  /** 请求模型严格返回合法 JSON 对象（不兼容的本机端点会自动降级重试） */
  jsonMode?: boolean;
  /** 更强约束：直接给出 JSON Schema（端点不支持时逐级回退到 json_object / 纯文本） */
  jsonSchema?: { name: string; schema: Record<string, unknown> };
  /** 返回原始 message（含 tool_calls），用于工具循环 */
  raw?: boolean;
}

export interface LLMResult {
  content: string;
  /** 推理模型的原始思考内容（部分模型把结果写在这里，供调用方兜底解析） */
  reasoningContent?: string;
  toolCalls: ToolCall[];
  finishReason: string;
  usage?: { prompt: number; completion: number };
}

export interface LLMConfig {
  baseURL: string;
  apiKey?: string;
  model: string;
  timeoutMs?: number;
  /** 展示名（用于日志与状态展示） */
  name?: string;
  /** 该端点是否需要密钥 */
  requiresKey?: boolean;
}

export class LLMClient {
  /** 当前模型名（可能因降级而变化） */
  model: string;
  /** 当前端点（降级可能跨端点，不只是换模型名） */
  baseURL: string;
  /** 当前端点的展示名 */
  name: string;
  private apiKey?: string;
  private timeoutMs: number;
  private lastError: string | null = null;

  constructor(private cfg: LLMConfig) {
    this.model = cfg.model;
    this.baseURL = cfg.baseURL;
    this.name = cfg.name ?? cfg.baseURL;
    this.apiKey = cfg.apiKey;
    this.timeoutMs = cfg.timeoutMs ?? 60000;
  }

  /**
   * 切换模型 —— 支持换模型名，也支持**跨端点**切换。
   *
   * 为什么需要跨端点：小葫芦可以同时配多个供应商
   * （本机 Ollama + 云端 DeepSeek）。一个端点整体挂了，
   * 光换模型名是没用的 —— 得换到另一个端点去。
   */
  switchModel(model: string, opts?: { baseURL?: string; apiKey?: string; name?: string; timeoutMs?: number }): void {
    this.model = model;
    (this.cfg as LLMConfig).model = model;
    if (opts?.baseURL) {
      this.baseURL = opts.baseURL;
      (this.cfg as LLMConfig).baseURL = opts.baseURL;
    }
    if (opts?.apiKey !== undefined) {
      this.apiKey = opts.apiKey;
      (this.cfg as LLMConfig).apiKey = opts.apiKey;
    }
    if (opts?.name) {
      this.name = opts.name;
    }
    if (opts?.timeoutMs) {
      this.timeoutMs = opts.timeoutMs;
    }
  }

  /** 当前 provider 的人类可读标识，如「DeepSeek 官方 · deepseek-chat」 */
  get label(): string {
    return `${this.name} · ${this.model}`;
  }

  /** 最近一次请求是否失败（供降级判断）。 */
  get lastFailed(): boolean {
    return this.lastError !== null;
  }

  get lastErrorMessage(): string | null {
    return this.lastError;
  }

  private async post(body: unknown, signal?: AbortSignal): Promise<any> {
    const timeoutMs = this.timeoutMs;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', () => controller.abort(), { once: true });
    }

    let lastErr: Error = new Error('未执行');
    // 瞬时故障（限额/过载）重试：实测 503 no_healthy_account 在几百毫秒后重试即恢复
    const RETRIES = 2;

    try {
      for (let attempt = 0; attempt <= RETRIES; attempt++) {
        try {
          const res = await fetch(`${this.baseURL.replace(/\/+$/, '')}/chat/completions`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {}),
            },
            body: JSON.stringify(body),
            signal: controller.signal,
          });

          if (!res.ok) {
            const text = await res.text().catch(() => '');
            // 503/429/502/504 是瞬时故障 → 重试；4xx（鉴权/参数错）重试无意义
            const retryable = [429, 500, 502, 503, 504].includes(res.status);
            const err = new Error(`HTTP ${res.status} ${res.statusText} ${text.slice(0, 300)}`);
            (err as any).status = res.status;
            (err as any).retryable = retryable;
            throw err;
          }
          return await res.json();
        } catch (err) {
          lastErr = err as Error;
          // 用户主动取消 → 不重试
          if (signal?.aborted || controller.signal.aborted) throw lastErr;
          const status = (err as any).status;
          const retryable = (err as any).retryable === true || [429, 500, 502, 503, 504].includes(status);
          if (retryable && attempt < RETRIES) {
            // 指数退避：300ms → 900ms
            await new Promise((r) => setTimeout(r, 300 * Math.pow(3, attempt)));
            continue;
          }
          throw lastErr;
        }
      }
      throw lastErr;
    } finally {
      clearTimeout(timer);
    }
  }

  /** 单轮补全。 */
  async chat(messages: ChatMessage[], opts: CompleteOptions = {}): Promise<LLMResult> {
    const body: Record<string, unknown> = {
      model: this.model,
      messages,
      temperature: opts.temperature ?? 0.3,
      max_tokens: opts.maxTokens ?? 4096,
    };
    if (opts.tools && opts.tools.length > 0) {
      body.tools = opts.tools;
      body.tool_choice = 'auto';
    }
    if (opts.jsonMode) {
      body.response_format = { type: 'json_object' };
    }
    if (opts.jsonSchema) {
      body.response_format = {
        type: 'json_schema',
        json_schema: { name: opts.jsonSchema.name, schema: opts.jsonSchema.schema, strict: false },
      };
    }

    let json: any;
    try {
      json = await this.post(body, opts.signal);
    } catch (err) {
      // 部分本机或旧版兼容端点不支持结构化输出，逐级回退：json_schema → json_object → 纯文本
      const status = (err as any)?.status;
      const unsupported = status === 400 || status === 422 || status === 404;
      if (opts.jsonSchema && unsupported) {
        body.response_format = { type: 'json_object' };
        try {
          json = await this.post(body, opts.signal);
        } catch (schemaErr) {
          const s2 = (schemaErr as any)?.status;
          if (s2 === 400 || s2 === 422) {
            delete body.response_format;
            try {
              json = await this.post(body, opts.signal);
            } catch (finalErr) {
              (this as any).lastError = (finalErr as Error).message;
              throw finalErr;
            }
          } else {
            (this as any).lastError = (schemaErr as Error).message;
            throw schemaErr;
          }
        }
      } else if (opts.jsonMode && (status === 400 || status === 422)) {
        delete body.response_format;
        try {
          json = await this.post(body, opts.signal);
        } catch (retryErr) {
          (this as any).lastError = (retryErr as Error).message;
          throw retryErr;
        }
      } else {
        // 记录最后一次失败，供降级逻辑判断
        (this as any).lastError = (err as Error).message;
        throw err;
      }
    }
    (this as any).lastError = null;

    const msg = json?.choices?.[0]?.message;
    if (!msg) throw new Error(`响应结构异常: ${JSON.stringify(json).slice(0, 300)}`);

    // 关键：推理模型内容在 reasoning_content，content 可能为空
    const content =
      (typeof msg.content === 'string' && msg.content.trim())
        ? msg.content
        : (typeof msg.reasoning_content === 'string' ? msg.reasoning_content : '');

    const usage = json?.usage
      ? { prompt: json.usage.prompt_tokens ?? 0, completion: json.usage.completion_tokens ?? 0 }
      : undefined;

    // DSML 兜底：网关漏转工具调用时，模型会把调用意图写进 content。
    // 解析出来重新当成 toolCalls，避免这串标记被当成"最终回答"展示给用户。
    let toolCalls: ToolCall[] = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
    let finalContent = content ?? '';
    if (finalContent.includes('DSML')) {
      const parsed = parseDsmlToolCalls(finalContent);
      if (toolCalls.length === 0 && parsed.toolCalls.length > 0) {
        toolCalls = parsed.toolCalls;
      }
      finalContent = parsed.cleanText;
    }

    return {
      content: finalContent,
      reasoningContent: typeof msg.reasoning_content === 'string' ? msg.reasoning_content : '',
      toolCalls,
      finishReason: json?.choices?.[0]?.finish_reason ?? 'stop',
      usage,
    };
  }

  /** 流式单轮补全 —— 支持 OpenAI SSE、推理模型 reasoning_content、增量 tool_calls 与按分片续期防超时截断。 */
  async chatStream(
    messages: ChatMessage[],
    opts: CompleteOptions = {},
    onDelta?: (chunk: string) => void,
  ): Promise<LLMResult> {
    const body: Record<string, unknown> = {
      model: this.model,
      messages,
      temperature: opts.temperature ?? 0.3,
      max_tokens: opts.maxTokens ?? 4096,
      stream: true,
    };
    if (opts.tools && opts.tools.length > 0) {
      body.tools = opts.tools;
      body.tool_choice = 'auto';
    }

    const controller = new AbortController();
    // 按分片活跃自动续期的空闲超时（避免长回答总耗时超过 60s 时在正在吐字途中被误杀截断）
    const idleMs = Math.max(45_000, this.timeoutMs);
    let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => controller.abort(), idleMs);
    const touchIdleTimer = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => controller.abort(), idleMs);
    };

    if (opts.signal) {
      if (opts.signal.aborted) controller.abort();
      else opts.signal.addEventListener('abort', () => controller.abort(), { once: true });
    }

    try {
      const res = await fetch(`${this.baseURL.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {}),
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      touchIdleTimer();

      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`HTTP ${res.status} ${res.statusText} ${text.slice(0, 300)}`);
      }

      const ctype = res.headers.get('content-type') ?? '';
      // 部分本机网关忽略 stream:true 直接回 JSON —— 平滑兼容
      if (!ctype.includes('text/event-stream') || !res.body) {
        const json = (await res.json()) as any;
        const msg = json?.choices?.[0]?.message;
        const content =
          typeof msg?.content === 'string' && msg.content.trim()
            ? msg.content
            : typeof msg?.reasoning_content === 'string'
              ? msg.reasoning_content
              : '';
        if (content && onDelta) onDelta(content);
        this.lastError = null;
        return {
          content,
          toolCalls: Array.isArray(msg?.tool_calls) ? msg.tool_calls : [],
          finishReason: json?.choices?.[0]?.finish_reason ?? 'stop',
        };
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buf = '';
      let contentAcc = '';
      let reasoningAcc = '';
      let finishReason = 'stop';
      const toolMap = new Map<number, ToolCall>();
      // 流式 DSML 防闪烁闸门：一旦检测到 `<｜` / `<|` 前缀，先暂存，确认是 DSML 就彻底静默不推给 UI
      let pendingStream = '';
      let inDsmlBlock = false;
      const emitSafeDelta = (chunk: string) => {
        if (!onDelta || !chunk || inDsmlBlock) return;
        pendingStream += chunk;
        // 已经明确进入 DSML 标记：立即截断并静默后续流
        const dsmlIdx = pendingStream.search(/<[｜|]{1,2}DSML/);
        if (dsmlIdx !== -1) {
          const safePrefix = pendingStream.slice(0, dsmlIdx);
          if (safePrefix) onDelta(safePrefix);
          pendingStream = '';
          inDsmlBlock = true;
          return;
        }
        // 末尾如果可能是 `<｜DSML` 的未完整前缀（最多 10 字符），先留一小段缓冲再推
        const tailMatch = pendingStream.match(/<[｜|]{0,2}(?:D(?:S(?:M(?:L)?)?)?)?$/);
        if (tailMatch && tailMatch.index !== undefined) {
          const safe = pendingStream.slice(0, tailMatch.index);
          if (safe) onDelta(safe);
          pendingStream = pendingStream.slice(tailMatch.index);
          return;
        }
        onDelta(pendingStream);
        pendingStream = '';
      };

      const processLine = (rawLine: string) => {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) return;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') return;

        let parsed: any;
        try {
          parsed = JSON.parse(payload);
        } catch {
          return;
        }
        const choice = parsed?.choices?.[0];
        if (!choice) return;
        if (choice.finish_reason) finishReason = choice.finish_reason;

        const delta = choice.delta;
        if (!delta) return;

        if (typeof delta.content === 'string' && delta.content.length > 0) {
          contentAcc += delta.content;
          emitSafeDelta(delta.content);
        }
        if (typeof delta.reasoning_content === 'string' && delta.reasoning_content.length > 0) {
          reasoningAcc += delta.reasoning_content;
        }
        if (Array.isArray(delta.tool_calls)) {
          for (const tc of delta.tool_calls) {
            const idx = typeof tc.index === 'number' ? tc.index : 0;
            const existing = toolMap.get(idx) ?? {
              id: tc.id || `call_${idx}`,
              type: 'function' as const,
              function: { name: '', arguments: '' },
            };
            if (tc.id) existing.id = tc.id;
            if (tc.function?.name) existing.function.name += tc.function.name;
            if (tc.function?.arguments) existing.function.arguments += tc.function.arguments;
            toolMap.set(idx, existing);
          }
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          // 冲洗解码器残留字节与最后一行未带换行符的缓冲块，防止末尾丢字
          buf += decoder.decode();
          if (buf.trim()) {
            for (const rem of buf.split(/\r?\n/)) {
              processLine(rem);
            }
          }
          break;
        }
        touchIdleTimer();
        buf += decoder.decode(value, { stream: true });

        let nlIdx: number;
        while ((nlIdx = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, nlIdx);
          buf = buf.slice(nlIdx + 1);
          processLine(line);
        }
      }

      // 冲洗非 DSML 尾部缓冲
      if (pendingStream && !inDsmlBlock && onDelta) {
        onDelta(pendingStream);
        pendingStream = '';
      }

      let finalContent = contentAcc.trim() ? contentAcc : reasoningAcc;
      if (!contentAcc.trim() && reasoningAcc && onDelta) {
        onDelta(reasoningAcc);
      }

      let streamToolCalls = [...toolMap.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
      if (finalContent.includes('DSML')) {
        const parsed = parseDsmlToolCalls(finalContent);
        if (streamToolCalls.length === 0 && parsed.toolCalls.length > 0) {
          streamToolCalls = parsed.toolCalls;
        }
        finalContent = parsed.cleanText;
      }

      this.lastError = null;
      return {
        content: finalContent,
        toolCalls: streamToolCalls,
        finishReason,
      };
    } catch (err) {
      this.lastError = (err as Error).message;
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** 兼容旧接口：只要文本。 */
  async complete(messages: ChatMessage[], opts: CompleteOptions = {}): Promise<string> {
    const r = await this.chat(messages, opts);
    return r.content;
  }

  /** 启动自检。 */
  async ping(): Promise<{ ok: boolean; detail: string; model: string }> {
    try {
      const r = await this.chat([{ role: 'user', content: '回复：ok' }], {
        maxTokens: 24,
        temperature: 0,
      });
      return { ok: r.content.trim().length > 0, detail: r.content.trim().slice(0, 60), model: this.model };
    } catch (err) {
      return { ok: false, detail: (err as Error).message, model: this.model };
    }
  }
}
