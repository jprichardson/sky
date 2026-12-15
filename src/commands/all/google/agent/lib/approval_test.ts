import { spyOn } from 'bun:test'
import { AccountResolutionError, DRIVE_FOLDER_MIME, WORKSPACE_MIME } from '#lib/google/mod.ts'
import { saveAccountTokens, saveOAuthClient } from '#lib/google/tokens.ts'
import { TestSecretsProvider } from '#lib/secrets/TestSecretsProvider.ts'
import { assert, test } from '#test'
import { missionAccount, missionApprovalKey, missionNeedsApproval } from './approval.ts'

const DOC_ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcd'

test('missionNeedsApproval', async (t) => {
  await t.step('a create-only mission runs without a go', () => {
    assert({
      given: 'a mission with no target and no import',
      should: 'need no approval',
      actual: missionNeedsApproval({ mission: 'Create a doc titled Atlas Q3 Plan with: ...' }),
      expected: false,
    })
  })
  await t.step('a mission aimed at an existing file asks', () => {
    assert({
      given: 'a mission with a target file',
      should: 'need approval',
      actual: missionNeedsApproval({ mission: 'Tighten the Outlook section', file: DOC_ID }),
      expected: true,
    })
  })
  await t.step('an import runs without a go', () => {
    assert({
      given: 'a mission importing a local file into a new Google Doc',
      should: 'need no approval',
      actual: missionNeedsApproval({ mission: 'Review this contract', import: '~/deals/atlas-msa.pdf' }),
      expected: false,
    })
  })
  await t.step('a read-only mission on an existing file runs without a go', () => {
    assert({
      given: 'a targeted mission marked read-only',
      should: 'need no approval',
      actual: missionNeedsApproval({ mission: 'List every tab with its contents', file: DOC_ID, readOnly: true }),
      expected: false,
    })
  })
  await t.step('only a real read-only mark exempts a targeted mission', () => {
    assert({
      given: 'a targeted mission whose read-only mark is false or not a boolean',
      should: 'need approval',
      actual: [
        missionNeedsApproval({ mission: 'Tighten the Outlook section', file: DOC_ID, readOnly: false }),
        missionNeedsApproval({ mission: 'Tighten the Outlook section', file: DOC_ID, readOnly: 'true' }),
      ],
      expected: [true, true],
    })
  })
  await t.step('a read-only import runs without a go', () => {
    assert({
      given: 'a read-only mission importing a local file',
      should: 'need no approval',
      actual: missionNeedsApproval({
        mission: 'Summarize this contract',
        import: '~/deals/atlas-msa.pdf',
        readOnly: true,
      }),
      expected: false,
    })
  })
})

test('missionApprovalKey', async (t) => {
  await t.step('a targeted mission scopes to its file id', () => {
    assert({
      given: 'a target given as a Docs URL',
      should: 'key on the file id',
      actual: missionApprovalKey({ file: `https://docs.google.com/document/d/${DOC_ID}/edit` }),
      expected: DOC_ID,
    })
  })
  await t.step('a create mission has no key', () => {
    assert({
      given: 'no target',
      should: 'have no key',
      actual: missionApprovalKey({ mission: 'x' }),
      expected: undefined,
    })
  })
})

test('mission account checks use link keys and keep folders read-only', async () => {
  const secrets = new TestSecretsProvider()
  const email = 'jane@example.com'
  await saveOAuthClient(secrets, { clientId: 'id', clientSecret: 'secret' })
  await saveAccountTokens(secrets, email, { refreshToken: 'rt', accessToken: 'at', scopes: [] })
  const http = spyOn(globalThis, 'fetch').mockImplementation((async (input: unknown, init?: RequestInit) => {
    const id = new URL(String(input)).pathname.split('/').at(-1)
    const key = new Headers(init?.headers).get('X-Goog-Drive-Resource-Keys')
    if (key !== `${id}/0-Atlas`) return new Response(null, { status: 404 })
    return Response.json({ id, name: 'Atlas', mimeType: id === DOC_ID ? WORKSPACE_MIME.doc : DRIVE_FOLDER_MIME })
  }) as typeof fetch)
  try {
    const file = `https://drive.google.com/file/d/${DOC_ID}/view?resourcekey=0-Atlas`
    const folder = 'https://drive.google.com/drive/folders/atlas-shared-folder-123?resourcekey=0-Atlas'
    const refusal = await missionAccount({ file: folder }, secrets).catch((err) => err)
    assert({
      given: 'a document and a folder that both require the sharing key',
      should: 'find the document for approval and accept the folder only for inspection, without an edit grant',
      actual: [
        await missionAccount({ file }, secrets),
        await missionAccount({ file: folder, readOnly: true }, secrets),
        missionApprovalKey({ file: folder }),
        refusal instanceof AccountResolutionError && refusal.message.includes('--read-only'),
      ],
      expected: [email, email, undefined, true],
    })
  } finally {
    http.mockRestore()
  }
})

test('missionAccount', async (t) => {
  const keychain = async (...emails: string[]) => {
    const secrets = new TestSecretsProvider()
    await saveOAuthClient(secrets, { clientId: 'id', clientSecret: 'secret' })
    for (const email of emails) await saveAccountTokens(secrets, email, { refreshToken: 'rt', scopes: [] })
    return secrets
  }
  const mission = { mission: 'Review this contract', import: '~/deals/atlas-msa.pdf' }

  await t.step('an import with one connected account runs as it', async () => {
    assert({
      given: 'one connected account and no account named',
      should: 'name that account',
      actual: await missionAccount(mission, await keychain('jane@atlas.example')),
      expected: 'jane@atlas.example',
    })
  })
  await t.step('an import whose account is an open choice has none', async () => {
    const secrets = await keychain('jane@atlas.example', 'jane@cedar.example')
    const open = await missionAccount(mission, secrets).then(
      () => undefined,
      (err) => err,
    )
    assert({
      given: 'two work accounts, with no account named and with one named by a part of it',
      should: 'leave the choice open rather than guess, and take the named one',
      actual: [open instanceof AccountResolutionError, await missionAccount({ ...mission, account: 'cedar' }, secrets)],
      expected: [true, 'jane@cedar.example'],
    })
  })
})
