// Route wrapper: authentication, minimum role, in-memory rate limit, uniform errors.
// Business rules are NOT here (they are in SQL, see rpc.ts).
import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse, type AccountContext } from '@/lib/auth/account'
import type { AccountRole } from '@/lib/auth/roles'
import { httpStatusFor, type RpcResult } from './status'
import { ValidationError } from './validate'

import { checkRateLimit } from '@/lib/rate-limit'

export function errorJson(code: string, message: string, status: number) {
  return NextResponse.json({ error: { code, message } }, { status })
}
/** Convert an SQL function result into a consistent HTTP response. */
export function resultJson(r: RpcResult) {
  const status = httpStatusFor(r.result)
  if (status === 200) return NextResponse.json({ data: r })
  return errorJson(r.result, `Request rejected: ${r.result}`, status)
}

export function ttcRoute<C = unknown>(
  minRole: AccountRole,
  handler: (req: Request, ctx: AccountContext, params: C) => Promise<Response>,
  opts: { writesPerMinute?: number } = {},
) {
  return async (req: Request, routeCtx?: { params: Promise<C> }): Promise<Response> => {
    try {
      const ctx = await requireRole(minRole)
      if (req.method !== 'GET' && !checkRateLimit(`ttc:${ctx.userId}`, { limit: opts.writesPerMinute ?? 60, windowMs: 60_000 }).success) {
        return errorJson('rate_limited', 'Too many requests', 429)
      }
      const params = (routeCtx ? await routeCtx.params : {}) as C
      return await handler(req, ctx, params)
    } catch (err) {
      if (err instanceof ValidationError) return errorJson('invalid_request', err.message, 400)
      if (err instanceof Error && err.message === 'database_error') return errorJson('database_error', 'Database operation failed', 500)
      return toErrorResponse(err)
    }
  }
}
