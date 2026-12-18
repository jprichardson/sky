const direction =
  /^(?:insert|fill in|add your|your|placeholder|clarify|choose|provide|confirm|specify|decide|note to|ask the owner)\b/iu
const missing = /^(?:name|date|amount|answer|response|details|todo|tbd|fixme|\.{3}|…)$/iu
const addressed = /^[\p{L} .'-]{1,48}:\s*\S/u

/** Check the message itself, including restored and edited versions. Leave Markdown links intact. */
export function hasReplyPlaceholder(text: string): boolean {
  if (/\{\{[^{}]+\}\}|^\s*(?:TODO|FIXME)\s*:/mu.test(text)) return true
  if (/^\s*(?:(?:date|amount|name|time)\s*:?\s+)?TBD\s*$/imu.test(text)) return true
  for (const match of text.matchAll(/\[([^[\]]+)\](?!\()/gu)) {
    const note = match[1].trim()
    if (direction.test(note) || missing.test(note) || addressed.test(note)) return true
  }
  return false
}
