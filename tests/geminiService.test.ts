import assert from 'node:assert/strict';
import test from 'node:test';
import { askGemini, DEFAULT_CHAT_MODEL, fetchAvailableModelsFromApi, getStoredModel } from '../src/services/geminiService.ts';
import type { AssistantStatus, ContextData } from '../src/services/geminiService.ts';
import { handleGeminiProxy } from '../server/geminiProxy.ts';

const context: ContextData = { station: 'Phú Bài', model: 'Seasonal', horizon: 1 };

test('assistant goes through the server proxy, never sends a key, and reports real outcomes', async t => {
  const values = new Map<string, string>();
  const storageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) } });
  t.after(() => { if (storageDescriptor) Object.defineProperty(globalThis, 'localStorage', storageDescriptor); else Reflect.deleteProperty(globalThis, 'localStorage'); });
  assert.equal(getStoredModel(), DEFAULT_CHAT_MODEL);

  const fetchMock = t.mock.method(globalThis, 'fetch', async (url: string, options?: RequestInit) => {
    assert.equal(url, '/api/gemini/generate');
    const body = JSON.parse(String(options?.body));
    assert.equal(body.model, DEFAULT_CHAT_MODEL);
    assert.equal(body.contents.length, 1);
    assert.equal(body.contents[0].parts[0].text, 'MAE?');
    assert.equal('key' in body, false);
    assert.ok(options?.signal);
    return Response.json({ candidates: [{ content: { parts: [{ text: 'private thinking', thought: true }, { text: 'Giải thích' }, { text: 'MAE' }] } }] });
  });
  const statuses: AssistantStatus[] = [];
  const answer = await askGemini('MAE?', [{ id: 'welcome', role: 'assistant', content: 'welcome', timestamp: '' }, { id: 'question', role: 'user', content: 'MAE?', timestamp: '' }], context, undefined, status => statuses.push(status));
  assert.equal(answer, 'Giải thích\nMAE');
  assert.deepEqual(statuses, ['loading', 'online']);
  assert.equal(fetchMock.mock.callCount(), 1);

  fetchMock.mock.mockImplementation(async () => Response.json({ error: { message: 'Server chưa cấu hình GEMINI_API_KEY.' } }, { status: 503 }));
  statuses.length = 0;
  assert.match(await askGemini('MAE?', [], context, undefined, status => statuses.push(status)), /Chưa cấu hình API key trên server/);
  assert.deepEqual(statuses, ['loading', 'offline']);

  for (const response of [Response.json({error:{message:'Model unavailable'}}, {status:404}), Response.json({candidates:[]})]) {
    fetchMock.mock.mockImplementation(async () => response);
    statuses.length = 0;
    const fallback = await askGemini('MAE?', [], context, undefined, status => statuses.push(status));
    assert.match(fallback, /ngoại tuyến/);
    assert.deepEqual(statuses, ['loading', 'offline']);
  }
  fetchMock.mock.mockImplementation(async () => { throw new DOMException('timeout', 'TimeoutError'); });
  assert.match(await askGemini('MAE?', [], context), /quá thời gian chờ/);

  fetchMock.mock.mockImplementation(async (url: string) => {
    assert.equal(url, '/api/gemini/models');
    return Response.json({ models: [
      {name:'models/gemini-2.5-pro', supportedGenerationMethods:['generateContent']},
      {name:`models/${DEFAULT_CHAT_MODEL}`, supportedGenerationMethods:['generateContent']},
    ] });
  });
  assert.equal((await fetchAvailableModelsFromApi())[0].id, DEFAULT_CHAT_MODEL);
});

test('server proxy keeps the key in a header, validates input and caps output tokens', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const upstream = async (url: string, init?: RequestInit) => { calls.push({ url, init }); return Response.json({ ok: true }); };
  const post = (body: unknown) => new Request('http://x/api/gemini/generate', { method: 'POST', body: JSON.stringify(body) });

  assert.equal((await handleGeminiProxy(post({}), undefined, upstream)).status, 503);
  assert.equal((await handleGeminiProxy(new Request('http://x/api/gemini/other'), 'k', upstream)).status, 404);
  assert.equal((await handleGeminiProxy(post({ model: '../evil', contents: [{}] }), 'k', upstream)).status, 400);
  assert.equal((await handleGeminiProxy(post({ model: 'gemini-flash-latest', contents: [] }), 'k', upstream)).status, 400);
  assert.equal(calls.length, 0);

  const ok = await handleGeminiProxy(post({ model: 'gemini-flash-latest', contents: [{ role: 'user', parts: [{ text: 'hi' }] }], generationConfig: { maxOutputTokens: 999999 }, tools: ['nope'] }), 'secret-key', upstream);
  assert.equal(ok.status, 200);
  assert.equal(calls[0].url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-flash-latest:generateContent');
  assert.equal((calls[0].init?.headers as Record<string, string>)['x-goog-api-key'], 'secret-key');
  const sent = JSON.parse(String(calls[0].init?.body));
  assert.equal(sent.generationConfig.maxOutputTokens, 2048);
  assert.equal('tools' in sent, false);
  assert.equal(JSON.stringify(sent).includes('secret-key'), false);

  const models = await handleGeminiProxy(new Request('http://x/.netlify/functions/gemini/models'), 'secret-key', upstream);
  assert.equal(models.status, 200);
  assert.doesNotMatch(calls[1].url, /secret-key/);
});
