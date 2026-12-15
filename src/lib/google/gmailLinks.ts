/** Select the signed-in mailbox by address and open the thread regardless of its current labels. */
export function gmailThreadUrl(account: string, threadId: string): string {
  return `https://mail.google.com/mail/?authuser=${encodeURIComponent(account)}#all/${encodeURIComponent(threadId)}`
}

/** Receipts saved before the account selector used the sender's address as a browser profile index. */
export function normalizeGmailReceiptUrl(url: string): string {
  const legacy = /^https:\/\/mail\.google\.com\/mail\/u\/([^/?#]+)\/#sent\/([a-zA-Z0-9_-]+)$/.exec(url)
  if (!legacy) return url
  try {
    return gmailThreadUrl(decodeURIComponent(legacy[1]!), legacy[2]!)
  } catch {
    return url
  }
}
