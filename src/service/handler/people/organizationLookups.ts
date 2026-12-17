import { existsSync } from 'node:fs'
import * as path from 'node:path'
import type { OrganizationDraft, OrganizationRequest } from '#commands/all/org/lib/document.ts'
import { orgNameKey } from '#commands/all/org/lib/name.ts'
import { readJson, withProcessLock, writeJson } from '#lib/jobs/files.ts'
import { logger } from '#shared/log.ts'
import { hold } from '../../activity.ts'
import { companyLink, type OrganizationChoice, type ProfileFields } from './types.ts'

const log = logger('people')

interface Lookup {
  name: string
  linkedin?: string
  created: string
  error?: string
}

interface Options {
  stateDir: string
  lock: string
  draft: (request: OrganizationRequest) => Promise<OrganizationDraft>
  needed: (lookup: Lookup) => boolean
  publish: (lookup: Lookup, draft: OrganizationDraft) => Promise<void>
}

/** Only affiliations explicitly saved in People are eligible for research, including after a restart. */
export function createOrganizationLookups({ stateDir, lock, draft, needed, publish }: Options) {
  const file = path.join(stateDir, 'organization-lookups.json')
  const active = new Set<string>()
  // A local write or lock failure can happen after the person is safely on disk. Keep Retry available
  // for those jobs even when we cannot record the failure in the queue itself.
  const interrupted = new Map<string, Lookup>()
  async function read() {
    const jobs = (await readJson<Lookup[]>(file)) ?? []
    if (!interrupted.size) return jobs
    return [
      ...jobs.filter((job) => !interrupted.has(job.name)),
      ...Array.from(interrupted.values(), (job) => ({ ...job })),
    ]
  }

  function interrupt(job: Lookup) {
    interrupted.set(job.name, {
      ...job,
      error: 'Sky couldn’t update the lookup queue. Check that local storage is writable.',
    })
  }

  async function run(lookup: Lookup) {
    let result: OrganizationDraft | undefined
    if (needed(lookup)) {
      try {
        result = await draft({ name: lookup.name })
      } catch (error) {
        log.warn('Organization research failed: {error}', { error: String(error) })
      }
    }
    await withProcessLock(lock, async () => {
      const jobs = await read()
      const job = jobs.find((item) => item.name === lookup.name)
      if (!job || job.error) return
      if (needed(job)) {
        if (!result) job.error = 'Sky couldn’t look up the organization details.'
        else {
          try {
            await publish(job, result)
          } catch (error) {
            log.warn('Organization creation failed: {error}', { error: String(error) })
            job.error = 'Sky found the organization details but couldn’t save the organization file.'
          }
        }
      }
      if (!job.error) jobs.splice(jobs.indexOf(job), 1)
      await writeJson(file, jobs)
    })
  }

  // Bound model calls even when an import includes a long employment history.
  async function dispatch() {
    if (!existsSync(file)) return
    const jobs = await read()
    for (const job of jobs) {
      if (active.size >= 2) break
      if (job.error || active.has(job.name)) continue
      active.add(job.name)
      const release = hold('people organization lookup')
      void run(job)
        .catch((error) => {
          interrupt(job)
          log.warn('Could not finish an organization lookup: {error}', { error: String(error) })
        })
        .finally(() => {
          active.delete(job.name)
          release()
          start()
        })
    }
  }

  function start() {
    void dispatch().catch((error) =>
      log.warn('Could not start organization lookups: {error}', { error: String(error) }),
    )
  }

  /** Plan under the People write lock. Persist only once the person has been written. */
  async function plan(organizations: Pick<ProfileFields, 'current' | 'past'>, created: string) {
    const { current, past } = organizations
    if ([...current, ...past].every((org) => org.id)) return { organizations }
    const jobs = await read()
    const changed = new Set<Lookup>()
    function add(choice: OrganizationChoice): OrganizationChoice {
      if (choice.id) return choice
      const { name, linkedin } = choice
      const url = linkedin && companyLink(linkedin)
      const existing =
        (url && jobs.find((item) => item.linkedin && companyLink(item.linkedin) === url)) ||
        jobs.find((item) => orgNameKey(item.name) === orgNameKey(name))
      if (existing) {
        if (linkedin && !existing.linkedin) {
          existing.linkedin = linkedin
          changed.add(existing)
        }
        return { name: existing.name }
      }
      const job = { name, linkedin, created }
      jobs.push(job)
      changed.add(job)
      return { name }
    }
    return {
      organizations: { current: current.map(add), past: past.map(add) },
      async commit() {
        if (!changed.size) return
        try {
          await writeJson(file, jobs)
        } catch (error) {
          log.warn('Could not queue organization research: {error}', { error: String(error) })
          for (const job of changed) interrupt(job)
        }
      },
    }
  }

  async function status(choices: OrganizationChoice[]) {
    const missing = new Set(choices.filter((org) => !org.id).map((org) => orgNameKey(org.name)))
    if (!missing.size) return []
    const jobs = await read().catch((error) => {
      log.warn('Could not read organization lookup status: {error}', { error: String(error) })
      return [...interrupted.values()]
    })
    return jobs.filter((job) => missing.has(orgNameKey(job.name))).map(({ name, error }) => ({ name, error }))
  }

  async function pending() {
    return (await read()).filter((job) => !job.error).map((job) => job.name)
  }

  async function retry(name: string) {
    await withProcessLock(lock, async () => {
      const jobs = await read()
      const job = jobs.find((item) => item.name === name)
      if (!job?.error) return
      delete job.error
      await writeJson(file, jobs)
      interrupted.delete(name)
    })
    start()
  }

  return { plan, status, pending, retry, start }
}
