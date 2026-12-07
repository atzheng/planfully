import { handleEmail } from './email/handler';
import type { Env } from './env';
import { app } from './api/app';

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      return app.fetch(request, env, ctx);
    }
    const res = await env.ASSETS.fetch(request);
    // The SPA fallback would answer a wrong tarball URL with index.html and 200, and npx then
    // fails confusingly. Only real files exist under /agent/.
    if (
      pathname.startsWith('/agent/') &&
      (res.headers.get('content-type') ?? '').includes('text/html')
    ) {
      return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain' } });
    }
    return res;
  },

  async email(message: ForwardableEmailMessage, env: Env, ctx: ExecutionContext): Promise<void> {
    await handleEmail(message, env, ctx);
  },
};
