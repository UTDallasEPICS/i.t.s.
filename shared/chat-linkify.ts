/**
 * Turn a plain-text chat message into text/link segments for rendering.
 *
 * Messages are stored as plain text only (see chat_thread_messages); links are
 * derived at render time so that the link rule can change later without a data
 * migration, and so every surface (thread body, previews, future notifications)
 * can share the same rule. Never inject the output of this function as HTML.
 */

export type ChatMessageSegment =
  | { type: 'text', text: string }
  | { type: 'link', text: string, href: string }

/**
 * Requires an explicit `http(s)://` scheme or a `www.` prefix so ordinary prose
 * ("see notes.txt", "v1.2") is never turned into a link. Stops at whitespace and
 * at characters that cannot appear unescaped in a URL typed by a person.
 */
const URL_PATTERN = /(?:https?:\/\/|www\.)[^\s<>"'`]+/gi

/** Punctuation people put after a link rather than in it. */
const TRAILING_PUNCTUATION = /[.,;:!?…'"”’*_~]+$/

const OPENERS: Record<string, string> = { ')': '(', ']': '[', '}': '{' }

function countChar(value: string, char: string) {
  let total = 0
  for (const character of value) if (character === char) total++
  return total
}

/**
 * Drops sentence punctuation plus closing brackets that are not balanced by an
 * opener, so `(see https://example.com/a_(b))` keeps its inner paren.
 */
function trimCandidate(candidate: string) {
  let trimmed = candidate

  for (let guard = 0; guard < 32; guard++) {
    const before = trimmed

    trimmed = trimmed.replace(TRAILING_PUNCTUATION, '')

    const last = trimmed[trimmed.length - 1]
    const opener = last ? OPENERS[last] : undefined
    if (last && opener && countChar(trimmed, last) > countChar(trimmed, opener)) {
      trimmed = trimmed.slice(0, -1)
    }

    // A trailing '/' is part of the URL; anything else must have changed.
    if (trimmed === before) break
  }

  return trimmed
}

/** Returns a safe absolute href, or null when the candidate is not a usable link. */
function toHref(candidate: string) {
  const withScheme = candidate.toLowerCase().startsWith('www.') ? `https://${candidate}` : candidate

  let url: URL
  try {
    url = new URL(withScheme)
  }
  catch {
    return null
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  if (!url.hostname.includes('.')) return null
  return url.href
}

export function linkifyChatMessage(text: string): ChatMessageSegment[] {
  if (!text) return []

  const segments: ChatMessageSegment[] = []
  let cursor = 0

  for (const match of text.matchAll(URL_PATTERN)) {
    const start = match.index ?? 0
    const matching = trimCandidate(match[0])
    const href = matching ? toHref(matching) : null

    if (!href) continue

    if (start > cursor) segments.push({ type: 'text', text: text.slice(cursor, start) })
    segments.push({ type: 'link', text: matching, href })
    cursor = start + matching.length
  }

  if (cursor < text.length) segments.push({ type: 'text', text: text.slice(cursor) })

  return segments
}
