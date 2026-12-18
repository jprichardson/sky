import { Hono } from 'hono'
import { html } from 'hono/html'
import type { Tailnet } from '#lib/tailscale/identity.ts'
import { hash } from './catalog.ts'
import { mediaResponse, playback, readPart } from './recordings.ts'
import { mediaKey } from './replica.ts'
import { type CollectionStore, projected } from './store.ts'

// A separate, read-only surface for the invited Tailscale login. It never serves the owner's app,
// accepts a path from a visitor or interprets notebook Markdown as HTML.
export function connectionPage(store: CollectionStore, identity: () => Promise<Tailnet | null>) {
  const app = new Hono()
  app.onError((_, c) => c.text('This invitation is unavailable. Ask the owner to check sharing.', 403))
  app.get('/:invite', async (c) => {
    const email = c.req.header('tailscale-user-login')?.toLowerCase()
    const url = new URL(c.req.url)
    const invite = c.req.param('invite')
    const denied = () =>
      c.text('Open this invitation with the invited Tailscale account or ask the owner for access.', 403)
    c.header('Cache-Control', 'private, no-store')
    c.header('Referrer-Policy', 'no-referrer')
    c.header('X-Content-Type-Options', 'nosniff')
    c.header(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'; media-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    )
    if (!email || !/^[a-f0-9]{48}$/.test(invite) || url.hostname !== (await identity())?.host) return denied()
    const state = await store.read()
    const grants = state.grants.filter(
      (g) =>
        g.invite === invite &&
        g.email === email &&
        state.collections.some((col) => col.id === g.collection && col.revision === g.scope),
    )
    if (!grants.length) return denied()
    const all = await store.catalog()
    const recording = c.req.query('recording')
    if (recording) {
      const initial = playback(recording, c.req.header('range'))
      return mediaResponse(initial, async (request) => {
        const latest = request === initial ? state : await store.read()
        const rows = await projected(
          latest,
          request === initial ? all : await store.catalog(),
          (g) => g.invite === invite && g.email === email,
        )
        return readPart(store.options.data, rows, request)
      })
    }
    const transcript = c.req.query('transcript')
    if (transcript) {
      const rows = await projected(state, all, (g) => grants.includes(g))
      for (const { source } of rows)
        for (const f of source.files)
          if (hash(JSON.stringify([source.item.id, f.name])) === transcript) {
            c.header('Content-Disposition', "attachment; filename*=UTF-8''" + encodeURIComponent(f.name))
            return c.body(new Uint8Array(f.data), 200, { 'Content-Type': 'application/octet-stream' })
          }
      return denied()
    }
    const selected = c.req.query('collection')
    const groups = state.collections.filter((col) => grants.some((g) => g.collection === col.id))
    const current = groups.find((g) => hash(g.id) === selected) ?? groups[0]
    const list = await projected(state, all, (g) => grants.includes(g) && g.collection === current.id)
    return c.html(html`<!doctype html>
      <html lang="en">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width,initial-scale=1" />
          <title>sky · ${current.name}</title>
          <style>
            body {
              margin: 0 auto;
              padding: 3rem 1.25rem;
              max-width: 48rem;
              color: #202529;
              font: 18px/1.55 system-ui;
              overflow-wrap: anywhere;
            }
            a {
              color: #41658f;
              margin-right: 1em;
            }
            small {
              display: block;
              color: #586a7e;
            }
            h1 {
              letter-spacing: -0.04em;
              margin-bottom: 0.2em;
            }
            details {
              border-top: 1px solid #dde3ed;
              padding: 1em 0;
            }
            summary {
              cursor: pointer;
              font-weight: 550;
            }
            summary small {
              font-weight: 400;
            }
            pre {
              font: inherit;
              white-space: pre-wrap;
            }
            video {
              display: block;
              width: 100%;
              max-height: 65vh;
            }
          </style>
        </head>
        <body>
          <strong>sky</strong> · Shared with you · Read only
          <nav>${groups.map((g) => html`<a href="?collection=${hash(g.id)}">${g.name}</a>`)}</nav>
          <h1>${current.name}</h1>
          <p>${current.description}</p>
          ${
            list.length
              ? list.map(
                  ({ source, play }) => html`<details>
                    <summary>${source.item.title}<small>${source.item.date ?? ''}</small></summary>
                    <pre>${source.entry.doc.markdown}</pre>
                    ${source.files.map((f) => html`<a href="?transcript=${hash(JSON.stringify([source.item.id, f.name]))}">Download ${f.name}</a>`)}
                    ${play ? source.item.recordings.map((f) => html`<video aria-label="${f}" controls preload="none" src="?recording=${mediaKey(source, f)}"></video>`) : ''}
                  </details>`,
                )
              : 'There are no shared documents yet.'
          }
        </body>
      </html>`)
  })
  return app
}
