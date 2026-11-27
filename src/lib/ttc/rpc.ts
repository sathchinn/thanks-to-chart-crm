// Single entry to the TTC database functions (migration 062). All business rules
// live in SQL (transactional); this layer only validates input shape and maps
// result codes to HTTP statuses so routes and UI never re-implement rules.
import { supabaseAdmin } from '@/lib/flows/admin-client'

import { httpStatusFor, type RpcResult } from './status'
export { httpStatusFor, type RpcResult }

export async function rpc(fn: string, args: Record<string, unknown>): Promise<RpcResult> {
  const { data, error } = await supabaseAdmin().rpc(fn, args)
  if (error) {
    console.error(`[ttc] rpc ${fn} failed:`, error.code, error.message)
    throw new Error('database_error')
  }
  return (data ?? { result: 'error' }) as RpcResult
}
