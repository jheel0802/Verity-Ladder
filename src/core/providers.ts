import { spawn } from 'child_process';
import { CompletionRequest, CompletionResult, TierConfig } from './types';

export interface ModelProvider {
  complete(req: CompletionRequest, signal?: AbortSignal): Promise<CompletionResult>;
}

export type KeyResolver = (keyName: string) => Promise<string | undefined>;

async function postJson(url: string, headers: Record<string, string>, body: unknown, signal?: AbortSignal): Promise<any> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal,
  });
  const text = await res.text();
  if (!res.ok) {
    let msg = text.slice(0, 300);
    try {
      const j = JSON.parse(text);
      msg = j.error?.message ?? j.message ?? msg;
    } catch {
      /* keep raw text */
    }
    throw new Error(`${res.status} ${msg}`);
  }
  return JSON.parse(text);
}

/**
 * How long to wait before one retry of a rate-limited (429) or busy (503) request, or undefined to not retry.
 * Groq says how long ("Please try again in 14.11s"); a refused request is not billed, so waiting is free.
 */
export function retryDelayMs(message: string, maxWaitMs = 40_000): number | undefined {
  const status = Number(message.slice(0, 3));
  if (status === 429) {
    const m = message.match(/try again in (?:(\d+)m)?([\d.]+)s/i);
    const ms = m ? (Number(m[1] ?? 0) * 60 + Number(m[2])) * 1000 + 1000 : 10_000;
    return ms <= maxWaitMs ? ms : undefined;
  }
  if (status === 503 || status === 529 || /overloaded|high demand|UNAVAILABLE/.test(message)) return 5_000;
  return undefined;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(signal.reason ?? new Error('aborted'));
    });
  });

/** Ollama, Groq, OpenRouter, Cerebras, OpenAI and most others speak this format. */
// Preferred coding models, best first. Used when a tier says "model": "auto" or its model is gone.
const MODEL_PREFERENCE: RegExp[] = [
  // OpenAI's own API: a mid-priced current model, never the "pro" tier.
  /^gpt-5[\d.]*-terra$/,
  /^gpt-5[\d.]*-mini$/,
  /^gpt-5[\d.]*$/,
  /^gpt-4\.1$/,
  /^gpt-4o$/,
  /gpt-oss-120b/,
  /llama-3\.3-70b/,
  /qwen.*coder/,
  /qwen3/,
  /kimi/,
  /gemini-[\d.]+-flash$/,
  /gemini-[\d.]+-flash/,
  /gemini.*flash/,
  /gpt-oss-20b/,
  /devstral/,
  /codestral/,
  /mistral-(medium|large)/,
  /llama/,
];
const NOT_CHAT = /whisper|tts|embed|guard|image|audio|live|vision|orpheus|moderation|transcribe|veo|imagen|aqa|lite-preview-tts|-pro\b|realtime|search|davinci|babbage|dall-e|sora|computer-use|instruct|chat-latest|\d{4}-\d{2}-\d{2}/i;

/** Pick the best chat model for code from a provider's model list. Among equal matches, the newest-looking id wins. */
export function pickModel(ids: string[], avoid?: string): string | undefined {
  const usable = ids.map((id) => id.replace(/^models\//, '')).filter((id) => !NOT_CHAT.test(id) && id !== avoid);
  for (const re of MODEL_PREFERENCE) {
    const hits = usable.filter((id) => re.test(id)).sort().reverse();
    if (hits.length) return hits[0];
  }
  return usable[0];
}

async function listModels(base: string, key: string | undefined, signal?: AbortSignal): Promise<string[]> {
  const res = await fetch(`${base}/models`, { headers: key ? { authorization: `Bearer ${key}` } : {}, signal });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    let msg = body.slice(0, 200);
    try {
      const j = JSON.parse(body);
      msg = (Array.isArray(j) ? j[0]?.error?.message : j.error?.message) ?? msg;
    } catch {
      /* keep raw text */
    }
    throw new Error(`could not list models (${res.status}): ${msg}`);
  }
  const j: any = await res.json();
  return (j.data ?? j.models ?? []).map((m: any) => (m.id ?? m.name) as string).filter(Boolean);
}

const MODEL_GONE = /^404|model.*(does not exist|not found|decommissioned|deprecated|not supported)|no access to (the )?model/i;

/**
 * Ollama, Groq, Gemini, OpenRouter, Cerebras, OpenAI and most others speak this format.
 * If the configured model is gone (providers retire models often) or set to "auto",
 * the provider's own model list is used to pick a replacement, and that choice is reported.
 */
export function openAICompatible(tier: TierConfig, key?: string): ModelProvider {
  const base = (tier.baseUrl ?? '').replace(/\/+$/, '');
  let resolved: string | undefined = tier.model && !tier.model.startsWith('auto') ? tier.model : undefined;
  // "auto:free": only models the provider marks as free (OpenRouter ids end in ":free"), so a free tier never bills.
  const freeOnly = tier.model === 'auto:free';
  const pick = (ids: string[], avoid?: string) => pickModel(freeOnly ? ids.filter((id) => /:free$/.test(id)) : ids, avoid);
  // Low temperature keeps fixes predictable, but some newer reasoning models only accept the default.
  let sendTemperature = true;
  // Groq caps answers short unless asked, which cuts long code off mid-file.
  let maxOut: number | undefined = tier.maxOutputTokens ?? (/groq\.com/.test(base) ? 16384 : undefined);

  const post = (model: string, req: CompletionRequest, signal?: AbortSignal) =>
    postJson(
      `${base}/chat/completions`,
      key ? { authorization: `Bearer ${key}` } : {},
      {
        model,
        ...(sendTemperature ? { temperature: 0.1 } : {}),
        ...(maxOut ? { max_completion_tokens: maxOut } : {}),
        messages: [
          { role: 'system', content: req.system },
          { role: 'user', content: req.user },
        ],
      },
      signal,
    );

  const call = async (model: string, req: CompletionRequest, signal?: AbortSignal, waited = false): Promise<any> => {
    try {
      return await post(model, req, signal);
    } catch (e) {
      const wait = waited ? undefined : retryDelayMs((e as Error).message);
      if (wait !== undefined) {
        await sleep(wait, signal);
        return call(model, req, signal, true);
      }
      if (sendTemperature && /temperature/i.test((e as Error).message)) {
        sendTemperature = false;
        return post(model, req, signal);
      }
      if (maxOut && /max_completion_tokens|max_tokens/i.test((e as Error).message)) {
        maxOut = undefined; // the provider rejects the limit we asked for: use its default
        return post(model, req, signal);
      }
      throw e;
    }
  };

  return {
    async complete(req, signal) {
      let note: string | undefined;
      if (!resolved) {
        let ids: string[] = [];
        try {
          ids = await listModels(base, key, signal);
        } catch (e) {
          // Some providers do not support listing on this endpoint; fall back to a known alias.
          if (!/generativelanguage\.googleapis\.com/.test(base)) throw e;
          ids = ['gemini-flash-latest'];
        }
        resolved = pick(ids);
        if (!resolved) throw new Error(freeOnly ? 'the provider lists no free chat models' : 'the provider lists no usable chat models');
        note = `picked ${resolved} automatically`;
      }
      let data: any;
      try {
        data = await call(resolved, req, signal);
      } catch (e) {
        if (!MODEL_GONE.test((e as Error).message)) throw e;
        const gone = resolved;
        const replacement = pick(await listModels(base, key, signal), gone);
        if (!replacement) throw e;
        resolved = replacement;
        note = `${gone} is not available, used ${replacement} instead (update "model" in .verity.json)`;
        data = await call(resolved, req, signal);
      }
      return {
        text: data.choices?.[0]?.message?.content ?? '',
        tokensIn: data.usage?.prompt_tokens,
        tokensOut: data.usage?.completion_tokens,
        model: resolved,
        note,
        truncated: data.choices?.[0]?.finish_reason === 'length',
      };
    },
  };
}

export function anthropic(tier: TierConfig, key: string): ModelProvider {
  return {
    async complete(req, signal) {
      const data = await postJson(
        tier.baseUrl ?? 'https://api.anthropic.com/v1/messages',
        { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
        {
          model: tier.model,
          max_tokens: tier.maxOutputTokens ?? 16000,
          system: req.system,
          messages: [{ role: 'user', content: req.user }],
        },
        signal,
      );
      const text = (data.content ?? [])
        .filter((b: any) => b.type === 'text')
        .map((b: any) => b.text)
        .join('');
      return { text, tokensIn: data.usage?.input_tokens, tokensOut: data.usage?.output_tokens, truncated: data.stop_reason === 'max_tokens' };
    },
  };
}

/**
 * Claude Code in headless mode. Uses the person's existing Claude login (Pro/Max),
 * so no API key is needed. The prompt goes in on stdin.
 */
export function claudeCli(tier: TierConfig, cwd: string, timeoutMs = 180_000): ModelProvider {
  return {
    complete(req, signal) {
      return new Promise((resolve, reject) => {
        // dontAsk denies anything that would need approval (file edits, shell commands), so Claude Code
        // only answers and the extension stays in charge of applying and checking the change.
        const args = [
          '-p',
          '--output-format',
          'json',
          '--permission-mode',
          'dontAsk',
          ...(tier.continueSession ? ['--continue'] : []),
          ...(tier.args ?? []),
        ];
        const child = spawn(tier.command ?? 'claude', args, { cwd, shell: process.platform === 'win32' });
        let out = '';
        let err = '';
        const timer = setTimeout(() => {
          child.kill();
          reject(new Error('Claude Code timed out'));
        }, timeoutMs);
        signal?.addEventListener('abort', () => child.kill());
        child.stdout.on('data', (d) => (out += d));
        child.stderr.on('data', (d) => (err += d));
        child.on('error', (e) => {
          clearTimeout(timer);
          reject(new Error(`could not start "claude": ${e.message}`));
        });
        child.on('close', (code) => {
          clearTimeout(timer);
          if (code !== 0) return reject(new Error(`claude exited with ${code}: ${err.slice(0, 300)}`));
          try {
            const j = JSON.parse(out);
            resolve({ text: j.result ?? '', tokensIn: j.usage?.input_tokens, tokensOut: j.usage?.output_tokens });
          } catch {
            resolve({ text: out });
          }
        });
        child.stdin.write(`${req.system}\n\n${req.user}`);
        child.stdin.end();
      });
    },
  };
}

/** Build the provider for a model tier. Throws a plain-language error when a key is missing. */
export async function providerFor(tier: TierConfig, resolveKey: KeyResolver, cwd: string): Promise<ModelProvider> {
  const key = tier.key ? await resolveKey(tier.key) : undefined;
  if (tier.key && !key) throw new Error(`no value for ${tier.key}. Run "Verity Ladder: Set API key"`);
  switch (tier.provider) {
    case 'openai-compatible':
      return openAICompatible(tier, key);
    case 'anthropic':
      if (!key) throw new Error('the anthropic provider needs a "key" name in .verity.json');
      return anthropic(tier, key);
    case 'claude-cli':
      return claudeCli(tier, cwd);
    default:
      throw new Error(`tier "${tier.name}" is not a model tier`);
  }
}
