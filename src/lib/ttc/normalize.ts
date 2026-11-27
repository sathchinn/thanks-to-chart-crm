// Identifier normalisation. extractUsername is ported VERBATIM in behaviour
// from the TTC webhook (_shared/logic.ts) so customer-facing parsing is unchanged.

const USERNAME_OK = /^[A-Za-z0-9_-]{2,30}$/

export function extractUsername(t: string | null | undefined): string | null {
  const text = (t ?? '').trim()
  const ok = (c: string) => (USERNAME_OK.test(c) ? c : null)
  const link = text.match(/tradingview\.com\/u\/([A-Za-z0-9_-]+)/i)
  if (link) return ok(link[1] ?? '')
  const labelled = text.match(
    /^(?:my\s+)?(?:trading\s*view\s+)?(?:user\s*name|username|user\s*id|id)\s*(?:is|=|:|-)\s*@?([A-Za-z0-9_-]{2,30})\s*\.?$/i,
  )
  if (labelled) return ok(labelled[1] ?? '')
  return ok(text.replace(/^@/, ''))
}

/** Canonical TradingView username: no leading @, lower-case. null if invalid. */
export function normalizeUsername(raw: string | null | undefined): string | null {
  const u = extractUsername(raw)
  return u ? u.toLowerCase() : null
}

/** Digits only (E.164 without '+'). null if implausibly short/long. */
export function normalizeWhatsapp(raw: string | null | undefined): string | null {
  const d = (raw ?? '').replace(/\D/g, '')
  return d.length >= 8 && d.length <= 15 ? d : null
}

// TTC webhook: words that mean "show the menu" (MENU_WORDS in logic.ts).
export const MENU_WORDS = new Set(['hi', 'hello', 'hey', 'menu', 'start', 'help', 'yes', 'no', 'ok', 'okay'])
