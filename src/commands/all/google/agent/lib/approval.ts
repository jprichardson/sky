import { AccountResolutionError, DRIVE_FOLDER_MIME, resolveFileRef, type ParsedGoogleUrl } from '#lib/google/mod.ts'
import type { SecretsProvider } from '#lib/secrets/SecretsProvider.ts'
import { getReadTarget } from '../../lib/readWorkspaceFile.ts'
import { findOwningGoogleClient, newItemAccountEmail } from '../../lib/resolveClient.ts'

/**
 * When a mission needs the person's go, and what a go covers.
 *
 * A mission that only creates — a doc from the mission's own content, an
 * imported local file, a deck, a sheet — touches nothing existing of the
 * person's in Drive, so it runs without asking. A read-only mission
 * (`readOnly`) is given no tool that changes a file, so it runs without
 * asking even on an existing one. A mission that can change an existing
 * file (`file`) asks. A go for a targeted mission covers that file: later
 * missions on the same file id run without asking, in this chat and every
 * other.
 */
export function missionNeedsApproval(input: Record<string, unknown>): boolean {
  return typeof input.file === 'string' && input.readOnly !== true
}

/** The stable key a targeted mission's approval scopes to — its file id. */
export function missionApprovalKey(input: Record<string, unknown>): string | undefined {
  if (typeof input.file !== 'string') return undefined
  const ref = resolveFileRef(input.file)
  return ref?.kind === 'folder' ? undefined : ref?.fileId
}

/** A failed account check can skip approval, so it must use the same link key and access checks as execution. */
export async function resolveMissionTarget(options: {
  secrets: SecretsProvider
  requested?: string
  target: ParsedGoogleUrl
  readOnly: boolean
}) {
  const { secrets, requested, target, readOnly } = options
  const found = await findOwningGoogleClient({
    secrets,
    requested,
    what: `The target ${target.kind === 'folder' ? 'folder' : 'file'} ${target.fileId}`,
    attempt: (client) => getReadTarget(client, target),
  })
  if (found.value.mimeType === DRIVE_FOLDER_MIME && !readOnly) {
    throw new AccountResolutionError(
      `"${found.value.name}" is a folder. Use --read-only to inspect it or target the individual file to edit.`,
    )
  }
  return found
}

/**
 * The account a mission would run as, resolved as the run resolves it but
 * never asking: the connected account that can open the target file, else
 * the account something new comes from. Throws AccountResolutionError when
 * no account can open the file or the choice for a new one is still open —
 * a mission the run would stop before it starts.
 */
export async function missionAccount(input: Record<string, unknown>, secrets: SecretsProvider): Promise<string> {
  const requested = typeof input.account === 'string' ? input.account : undefined
  const target = typeof input.file === 'string' ? resolveFileRef(input.file) : null
  if (!target) return newItemAccountEmail({ secrets, requested })
  const found = await resolveMissionTarget({ secrets, requested, target, readOnly: input.readOnly === true })
  return found.client.email
}
