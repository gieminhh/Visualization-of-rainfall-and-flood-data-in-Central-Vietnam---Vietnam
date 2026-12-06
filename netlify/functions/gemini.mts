// Netlify Function: /api/gemini/* được rewrite về đây (xem public/_redirects và netlify.toml).
// Đặt GEMINI_API_KEY trong Netlify: Site configuration → Environment variables (KHÔNG dùng tiền tố VITE_).
import { handleGeminiProxy } from '../../server/geminiProxy.ts';

export default async (request: Request) => handleGeminiProxy(request, process.env.GEMINI_API_KEY);
