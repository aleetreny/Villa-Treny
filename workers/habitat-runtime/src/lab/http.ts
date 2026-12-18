import { z } from 'zod';
import { hasValidAdminToken } from '../auth';
import { adminSecret } from '../habitat-world';
import { errorResponse, jsonResponse, readJson } from '../http';
import type { DebateForum } from '../debate/forum';
import { LAB_EXPERIMENTS, humanMysterySubmitSchema } from '../../../../src/lib/lab/contracts';

const experimentSchema = z.enum(LAB_EXPERIMENTS);
const dateSchema = z.iso.date();
function json(value: unknown, cacheControl = 'public, max-age=10'): Response {
  const response = jsonResponse(value);
  response.headers.set('cache-control', cacheControl);
  response.headers.set('x-content-type-options', 'nosniff');
  return response;
}
const hex = (buffer: ArrayBuffer) => [...new Uint8Array(buffer)].map(x => x.toString(16).padStart(2, '0')).join('');
async function sign(secret: string, value: string) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(value)));
}
async function reader(request: Request, secret: string) {
  const cookie = request.headers.get('cookie')?.match(/(?:^|;\s*)__Host-villa-reader=([a-f0-9-]{36})\.([a-f0-9]{64})(?:;|$)/);
  if (!cookie?.[1] || !cookie[2]) return null;
  const expected = await sign(secret, 'reader:' + cookie[1]);
  // Constant-length keyed signatures, constant-time comparison.
  let difference = 0;
  for (let i = 0; i < 64; i++) difference |= expected.charCodeAt(i) ^ cookie[2].charCodeAt(i);
  return difference === 0 ? cookie[1] : null;
}

/** Public Lab routes read stored results without dispatching inference. Only
 * anonymous human mystery guesses accept signed-cookie PUT writes. */
export async function labHttp(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname !== '/v1/lab' && !url.pathname.startsWith('/v1/lab/') && !url.pathname.startsWith('/v1/admin/lab')) return null;
  const forum: DurableObjectStub<DebateForum> = env.DEBATE_FORUM.getByName('villa-treny-daily-v1');
  try {
    if (url.pathname.startsWith('/v1/admin/lab')) {
      const secret = adminSecret(env);
      if (!secret) return errorResponse(503, 'admin_not_configured', 'Administrative access is not configured.');
      if (!await hasValidAdminToken(request, secret)) return errorResponse(401, 'unauthorized', 'A valid bearer token is required.');
      if (request.method === 'GET' && url.pathname === '/v1/admin/lab') return json(await forum.labDiagnostics(), 'private, no-store');
      if (request.method === 'GET' && url.pathname === '/v1/admin/lab/export') return json(await forum.exportLab(dateSchema.parse(url.searchParams.get('date'))), 'private, no-store');
      if (request.method === 'POST' && url.pathname === '/v1/admin/lab/configure') return json(await forum.configureLab(await readJson(request)), 'private, no-store');
      return errorResponse(404, 'not_found', 'Route not found.');
    }
    const guessMatch = url.pathname.match(/^\/v1\/lab\/mystery\/(\d{4}-\d{2}-\d{2})\/guess$/);
    if (guessMatch) {
      if (!['GET', 'HEAD', 'PUT'].includes(request.method)) return errorResponse(405, 'method_not_allowed', 'Use GET or PUT for mystery guesses.');
      if ([...url.searchParams.keys()].length) throw new TypeError('unexpected_query');
      const date = dateSchema.parse(guessMatch[1]);
      const secret = adminSecret(env);
      if (!secret) return errorResponse(503, 'guessing_unavailable', 'Mystery guesses are temporarily unavailable.');
      let identity = await reader(request, secret);
      if (request.method === 'GET' || request.method === 'HEAD') {
        const fresh = !identity;
        identity ??= crypto.randomUUID();
        const stats = await forum.getMysteryGuess(date, identity);
        if (!stats) return errorResponse(404, 'mystery_not_found', 'No mystery puzzle is recorded for that date.');
        const response = json(stats, 'private, no-store');
        if (fresh) response.headers.set('set-cookie', `__Host-villa-reader=${identity}.${await sign(secret, 'reader:' + identity)}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=31536000`);
        return response;
      }
      if (request.headers.get('origin') !== url.origin || request.headers.get('sec-fetch-site') === 'cross-site') {
        return errorResponse(403, 'origin_required', 'Open the Lab before submitting a guess.');
      }
      if (!identity) return errorResponse(409, 'reader_cookie_required', 'Allow this site’s cookie, then try again.');
      const input = humanMysterySubmitSchema.parse(await readJson(request));
      const network = await sign(secret, 'network:' + new Date().toISOString().slice(0, 10) + ':' + (request.headers.get('cf-connecting-ip') ?? 'local'));
      const result = await forum.setMysteryGuess(date, identity, input.guess, network);
      if ('error' in result) {
        return errorResponse(
          result.error === 'rate_limited' ? 429 : 409,
          result.error,
          result.error === 'rate_limited' ? 'Too many changes. Try again later.' : 'No mystery puzzle is recorded for that date.',
        );
      }
      return json(result, 'private, no-store');
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') return errorResponse(405, 'read_only', 'The Lab is read-only.');
    if ([...url.searchParams.keys()].length) throw new TypeError('unexpected_query');
    if (url.pathname === '/v1/lab') return json(await forum.getLabOverview());
    if (url.pathname === '/v1/lab/summary') return json(await forum.getLabSummary(), 'public, max-age=15');
    const match = url.pathname.match(/^\/v1\/lab\/([a-z]+)(?:\/(\d{4}-\d{2}-\d{2}))?$/);
    if (match) {
      const experiment = experimentSchema.parse(match[1]);
      return json(match[2] ? await forum.getLabDay(experiment, dateSchema.parse(match[2])) : await forum.getLabHistory(experiment));
    }
    return errorResponse(404, 'not_found', 'Route not found.');
  } catch (error) {
    if (error instanceof z.ZodError || error instanceof TypeError) return errorResponse(400, 'invalid_lab_request', 'The request did not match the Lab contract.');
    throw error;
  }
}
