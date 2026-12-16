import { readTextFile } from '#shared/fs/mod.ts'
import { AboutMeDocument } from '#shared/models/AboutMe/mod.ts'
import PeopleStore from '#shared/models/Store/PeopleStore/mod.ts'
import { normalizeEntityName } from './resolve.ts'

/**
 * The owner and their current company, normalized as `excludeParties` compares them.
 *
 * Neither belongs in rel: most of a notebook is about both, so the link finds nothing.
 * About me names the owner. The company comes from the owner's own profile, where `org:`
 * is spelled the way the organization's page is; About me holds its formal name.
 * Without those files nothing is excluded.
 */
export async function ownerExclusionSet(config: {
  FILE_ABOUT_ME: string
  DIR_PEOPLE: string
  DIR_PEOPLE_OLD: string
}): Promise<Set<string>> {
  const about = await readTextFile(config.FILE_ABOUT_ME).catch(() => '')
  const name = AboutMeDocument.fromMarkdown(about).fullName
  if (!name) return new Set()
  const people = await PeopleStore.build([config.DIR_PEOPLE, config.DIR_PEOPLE_OLD])
  const profile = people.find(name)?.value
  return new Set([name, ...(profile?.names ?? []), profile?.org ?? ''].map(normalizeEntityName).filter(Boolean))
}
