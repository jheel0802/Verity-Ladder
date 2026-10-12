import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as http from 'http';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { openAICompatible, anthropic, claudeCli, providerFor } from '../core';

function fakeServer(handler: (body: any, headers: http.IncomingHttpHeaders, url: string) => { status?: number; json: unknown }) {
  return new Promise<{ url: string; close: () => void }>((resolve) => {
    const srv = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const out = handler(JSON.parse(raw || '{}'), req.headers, req.url ?? '');
        res.writeHead(out.status ?? 200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(out.json));
      });
    });
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as any).port;
      resolve({ url: `http://127.0.0.1:${port}`, close: () => srv.close() });
    });
  });
}

test('openai-compatible sends the right request and reads usage', async () => {
  let seen: any;
  const s = await fakeServer((body, headers, url) => {
    seen = { body, auth: headers.authorization, url };
    return { json: { choices: [{ message: { content: '```ts\nx\n```' } }], usage: { prompt_tokens: 12, completion_tokens: 3 } } };
  });
  try {
    const p = openAICompatible({ name: 'free', provider: 'openai-compatible', baseUrl: `${s.url}/v1/`, model: 'qwen' }, 'gsk_test');
    const r = await p.complete({ system: 'sys', user: 'hi' });
    assert.equal(seen.url, '/v1/chat/completions');
    assert.equal(seen.auth, 'Bearer gsk_test');
    assert.equal(seen.body.model, 'qwen');
    assert.deepEqual(seen.body.messages.map((m: any) => m.role), ['system', 'user']);
    assert.equal(r.text, '```ts\nx\n```');
    assert.equal(r.tokensIn, 12);
  } finally {
    s.close();
  }
});

test('provider errors carry the API message', async () => {
  const s = await fakeServer(() => ({ status: 429, json: { error: { message: 'Rate limit reached' } } }));
  try {
    const p = openAICompatible({ name: 'free', provider: 'openai-compatible', baseUrl: s.url, model: 'm' });
    await assert.rejects(p.complete({ system: '', user: '' }), /429 Rate limit reached/);
  } finally {
    s.close();
  }
});

test('anthropic adapter sends headers and joins text blocks', async () => {
  let seen: any;
  const s = await fakeServer((body, headers) => {
    seen = { body, key: headers['x-api-key'], ver: headers['anthropic-version'] };
    return { json: { content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }], usage: { input_tokens: 5, output_tokens: 2 } } };
  });
  try {
    const p = anthropic({ name: 'frontier', provider: 'anthropic', model: 'claude-x', baseUrl: `${s.url}/v1/messages` }, 'sk-ant');
    const r = await p.complete({ system: 'sys', user: 'hi' });
    assert.equal(seen.key, 'sk-ant');
    assert.equal(seen.ver, '2023-06-01');
    assert.equal(seen.body.system, 'sys');
    assert.equal(r.text, 'ab');
    assert.equal(r.tokensOut, 2);
  } finally {
    s.close();
  }
});

test('claude-cli reads the prompt from stdin and parses JSON output', async (t) => {
  if (process.platform === 'win32') return t.skip('posix shell script');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fakeclaude-'));
  const script = path.join(dir, 'claude');
  // Echo back the args and the stdin length so we can assert on both.
  fs.writeFileSync(
    script,
    '#!/bin/sh\nINPUT=$(cat)\nprintf \'{"result":"args=%s len=%s","usage":{"input_tokens":7,"output_tokens":1}}\' "$*" "${#INPUT}"\n',
  );
  fs.chmodSync(script, 0o755);
  const oldPath = process.env.PATH;
  process.env.PATH = `${dir}:${oldPath}`;
  try {
    const p = claudeCli({ name: 'frontier', provider: 'claude-cli', continueSession: true }, dir);
    const r = await p.complete({ system: 'S', user: 'hello' });
    assert.match(r.text, /args=-p --output-format json --permission-mode dontAsk --continue/);
    assert.match(r.text, /len=8/); // "S\n\nhello"
    assert.equal(r.tokensIn, 7);
  } finally {
    process.env.PATH = oldPath;
  }
});

test('missing key gives a plain-language error', async () => {
  await assert.rejects(
    providerFor({ name: 'free', provider: 'openai-compatible', baseUrl: 'x', model: 'm', key: 'GROQ_API_KEY' }, async () => undefined, '.'),
    /no value for GROQ_API_KEY/,
  );
});

test('a retired model is replaced from the provider model list', async () => {
  const calls: string[] = [];
  const srv = await new Promise<{ url: string; close: () => void }>((resolve) => {
    const s = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        if (req.url === '/v1/models') {
          calls.push('list');
          return res.end(JSON.stringify({ data: [{ id: 'whisper-large-v3' }, { id: 'llama-3.1-8b-instant' }, { id: 'openai/gpt-oss-120b' }] }));
        }
        const body = JSON.parse(raw);
        calls.push(body.model);
        if (body.model === 'llama-3.3-70b-versatile') {
          res.statusCode = 404;
          return res.end(JSON.stringify({ error: { message: 'The model `llama-3.3-70b-versatile` does not exist or you do not have access to it.' } }));
        }
        res.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));
      });
    });
    s.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(s.address() as any).port}`, close: () => s.close() }));
  });
  try {
    const p = openAICompatible({ name: 'free', provider: 'openai-compatible', baseUrl: `${srv.url}/v1`, model: 'llama-3.3-70b-versatile' });
    const r = await p.complete({ system: '', user: '' });
    assert.equal(r.model, 'openai/gpt-oss-120b');
    assert.match(r.note ?? '', /not available, used openai\/gpt-oss-120b/);
    assert.deepEqual(calls, ['llama-3.3-70b-versatile', 'list', 'openai/gpt-oss-120b']);
    // second call goes straight to the replacement
    await p.complete({ system: '', user: '' });
    assert.equal(calls.at(-1), 'openai/gpt-oss-120b');
  } finally {
    srv.close();
  }
});

test('pickModel prefers coding models and skips non-chat ones', async () => {
  const { pickModel } = await import('../core');
  assert.equal(pickModel(['models/embedding-001', 'models/gemini-2.5-flash-lite', 'models/gemini-3.5-flash', 'models/gemini-2.5-flash']), 'gemini-3.5-flash');
  assert.equal(pickModel(['whisper-large-v3', 'llama-3.1-8b-instant']), 'llama-3.1-8b-instant');
});

test('pickModel picks a mid-priced current OpenAI model, never pro or dated snapshots', async () => {
  const { pickModel } = await import('../core');
  const ids = ['gpt-5.5-pro', 'gpt-5.5', 'gpt-5.6-terra', 'gpt-5.6-terra-2026-08-01', 'gpt-5.4-mini', 'gpt-realtime', 'dall-e-3', 'text-embedding-3-small'];
  assert.equal(pickModel(ids), 'gpt-5.6-terra');
  assert.equal(pickModel(['gpt-5.5-pro', 'gpt-5.5', 'gpt-4o']), 'gpt-5.5');
  // Groq list is unaffected
  assert.equal(pickModel(['openai/gpt-oss-120b', 'llama-3.1-8b-instant', 'openai/gpt-oss-safeguard-20b']), 'openai/gpt-oss-120b');
});

test('models that reject temperature are retried without it', async () => {
  const bodies: any[] = [];
  const srv = await fakeServer((body) => {
    bodies.push(body);
    if ('temperature' in body) {
      return { status: 400, json: { error: { message: "Unsupported value: 'temperature' does not support 0.1 with this model. Only the default (1) value is supported." } } };
    }
    return { json: { choices: [{ message: { content: 'ok' } }] } };
  });
  try {
    const p = openAICompatible({ name: 'openai', provider: 'openai-compatible', baseUrl: srv.url, model: 'gpt-x' }, 'k');
    assert.equal((await p.complete({ system: '', user: '' })).text, 'ok');
    await p.complete({ system: '', user: '' });
    assert.equal(bodies.length, 3); // one rejected, then two without temperature
    assert.ok(!('temperature' in bodies[2]));
  } finally {
    srv.close();
  }
});
