// Message Library preview: fills {{variables}} with sample values (pure, unit-tested).
export const SAMPLE_VARS: Record<string, string> = { name: 'Asha', first_name: 'Asha', phone: '+91 98765 43210', product: 'TTC Crude Oil', date: '12 Jan', time: '4:00 PM' }
export function extractVars(body: string): string[] { return [...new Set([...body.matchAll(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi)].map((m) => m[1]!.toLowerCase()))] }
export function renderPreview(body: string, vars: Record<string, string> = SAMPLE_VARS): string {
  return body.replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi, (_m, k: string) => vars[k.toLowerCase()] ?? `{{${k}}}`)
}
