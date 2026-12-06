import { fileURLToPath } from 'node:url'
import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { handleGeminiProxy } from './server/geminiProxy.ts'

// Khi chạy `npm run dev`/`preview`, /api/gemini/* được xử lý ngay trong Vite bằng key GEMINI_API_KEY
// đọc từ .env.local. Key chỉ ở phía Node, không được nhúng vào bundle trình duyệt.
function geminiDevProxy(apiKey: string | undefined): Plugin {
  const middleware = async (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, next: () => void) => {
    if (!req.url?.startsWith('/api/gemini/')) return next()
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const request = new Request(new URL(req.url, 'http://localhost'), {
      method: req.method,
      headers: { 'Content-Type': 'application/json' },
      body: req.method === 'GET' || req.method === 'HEAD' ? undefined : Buffer.concat(chunks).toString('utf8'),
    })
    const response = await handleGeminiProxy(request, apiKey)
    res.statusCode = response.status
    res.setHeader('Content-Type', response.headers.get('Content-Type') ?? 'application/json')
    res.end(await response.text())
  }
  return {
    name: 'gemini-dev-proxy',
    configureServer: server => { server.middlewares.use(middleware) },
    configurePreviewServer: server => { server.middlewares.use(middleware) },
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  return {
    plugins: [
      react(),
      tailwindcss(),
      geminiDevProxy(env.GEMINI_API_KEY),
    ],
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
  }
})
