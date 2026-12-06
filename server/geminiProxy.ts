// Proxy Gemini chạy phía server (Netlify Function khi deploy, middleware Vite khi dev).
// API key chỉ nằm ở biến môi trường server GEMINI_API_KEY, không bao giờ gửi xuống trình duyệt.

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const MODEL_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/;
const MAX_BODY_CHARS = 200_000;
const MAX_OUTPUT_TOKENS = 2048;

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
const fail = (message: string, status: number) => json({ error: { message } }, status);

async function relay(upstream: Response): Promise<Response> {
  return new Response(await upstream.text(), {
    status: upstream.status,
    headers: { 'Content-Type': upstream.headers.get('Content-Type') ?? 'application/json' },
  });
}

/** Nhận request /api/gemini/models (GET) hoặc /api/gemini/generate (POST), gắn key rồi chuyển tiếp tới Gemini. */
export async function handleGeminiProxy(request: Request, apiKey: string | undefined, fetchImpl: FetchLike = fetch): Promise<Response> {
  const route = new URL(request.url).pathname.match(/\/gemini\/(models|generate)\/?$/)?.[1];
  if (!route) return fail('Không tìm thấy endpoint.', 404);
  if (!apiKey?.trim()) return fail('Server chưa cấu hình GEMINI_API_KEY.', 503);
  const headers = { 'x-goog-api-key': apiKey.trim(), 'Content-Type': 'application/json' };

  try {
    if (route === 'models') {
      if (request.method !== 'GET') return fail('Chỉ hỗ trợ GET.', 405);
      return relay(await fetchImpl(`${GEMINI_BASE}/models?pageSize=200`, { headers, signal: AbortSignal.timeout(10_000) }));
    }

    if (request.method !== 'POST') return fail('Chỉ hỗ trợ POST.', 405);
    const raw = await request.text();
    if (raw.length > MAX_BODY_CHARS) return fail('Yêu cầu quá lớn.', 413);
    let body: { model?: unknown; contents?: unknown; systemInstruction?: unknown; generationConfig?: Record<string, unknown> };
    try { body = JSON.parse(raw); } catch { return fail('Body không phải JSON hợp lệ.', 400); }
    if (typeof body.model !== 'string' || !MODEL_PATTERN.test(body.model)) return fail('Tên mô hình không hợp lệ.', 400);
    if (!Array.isArray(body.contents) || !body.contents.length) return fail('Thiếu nội dung hội thoại.', 400);

    // Chỉ chuyển tiếp các trường cần thiết, giới hạn số token đầu ra để tránh bị lạm dụng.
    const requested = Number(body.generationConfig?.maxOutputTokens);
    const payload = {
      contents: body.contents,
      ...(body.systemInstruction ? { systemInstruction: body.systemInstruction } : {}),
      generationConfig: {
        temperature: typeof body.generationConfig?.temperature === 'number' ? body.generationConfig.temperature : 0.3,
        maxOutputTokens: Number.isFinite(requested) && requested > 0 ? Math.min(requested, MAX_OUTPUT_TOKENS) : MAX_OUTPUT_TOKENS,
      },
    };
    return relay(await fetchImpl(`${GEMINI_BASE}/models/${body.model}:generateContent`, {
      method: 'POST', headers, body: JSON.stringify(payload), signal: AbortSignal.timeout(60_000),
    }));
  } catch (err) {
    const timeout = err instanceof Error && err.name === 'TimeoutError';
    return fail(timeout ? 'Gemini phản hồi quá thời gian chờ.' : 'Không kết nối được tới Gemini.', timeout ? 504 : 502);
  }
}
