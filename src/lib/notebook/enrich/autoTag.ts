import { type ModelChoice, OPUS } from '#shared/ai/models.ts'
import { chooseTags } from './classify.ts'
import { buildTagMenu, loadMessageCorpus, loadScoredTagMenu, type TagCount, tagHistoryFor } from './corpus.ts'

// Taxonomy floor: pre-2025 tags are the abandoned old style and never enter the
// menus. Backtested via slack:tags:eval — the floor lifted any-overlap 47%→59%
// and halved foreign-branch errors to 5% (1% on 2026-era threads).
const TAXONOMY_SINCE = '2025-01-01'

// projects/* is rel vocabulary, never tag vocabulary (standing rule): project
// membership is a reference, not a topic. Historical captures carry it as
// tags, so it must leave the menu here or the classifier re-learns it.
const isTopic = (row: TagCount): boolean => !row.tag.startsWith('projects/')

// summary:day and summary:week stamp their own files Summary/Daily and
// Summary/Weekly: what the file is, not a topic. The scored vocabulary spans
// every file, so they are in it, and a daily recap picks them.
const isScoredTopic = (row: TagCount): boolean => isTopic(row) && !row.tag.startsWith('Summary/')

export type AutoTagInput = {
  /**
   * Who or where the conversation is with, as the document's `to:` frontmatter
   * spells it — Slack channel or DM partner, email counterparty, meeting
   * attendees. Keys the history prior. Omit for media with no conversation
   * identity (journals, chats).
   */
  to?: string
  from?: string
  /**
   * The conversation the tag history keys on, where it is not `to`: a
   * video's `from:`, the speaker. Defaults to `to`.
   */
  conversation?: string
  summary?: string
  body: string
}

/**
 * Pick tags for a new capture from the corpus of already-archived messages of
 * the given mediums. The corpus is queried fresh from the service on every
 * call and the store follows the notebook files — landing in a file IS
 * joining the corpus, so hand-added tags are offerable on the next capture
 * with no separate state to maintain.
 *
 * Closed-menu by construction: the classifier can only return tags that
 * already exist on archived messages (verbatim-validated). Never throws;
 * undefined means abstain and the capture is written untagged.
 */
export async function autoTagMessage(
  input: AutoTagInput,
  opts: { mediums: string[]; kind?: string; maxTags?: number; comprehensive?: boolean },
): Promise<string | undefined> {
  try {
    const corpus = await loadMessageCorpus(opts.mediums)
    const records = corpus.records.filter((r) => r.date >= TAXONOMY_SINCE)
    const menu = buildTagMenu(records).filter(isTopic)
    if (menu.length === 0) return undefined

    const outcome = await chooseTags(
      {
        body: input.body,
        kind: opts.kind,
        maxTags: opts.maxTags,
        comprehensive: opts.comprehensive,
        to: input.to,
        from: input.from,
        summary: input.summary,
        tagHistory: tagHistoryFor(records, input.conversation ?? input.to),
        menu,
      },
      // Every medium tags on Opus. On the same video write-ups the fast role got
      // more than half its tags wrong, mostly the menu's commonest ones, and Opus
      // almost none; on chats Opus tied for the most accurate of seven models.
      OPUS,
    )
    return outcome.tags.length > 0 ? outcome.tags.join('; ') : undefined
  } catch {
    return undefined
  }
}

/**
 * Pick tags for a document no single archive files, such as a day's recap of
 * many Slack conversations: the classifier reads the whole document against
 * every tag in the notebook, most-scored first. Same closed menu and
 * never-throws contract as autoTagMessage; no conversation history applies.
 */
export async function autoTagFromScores(
  input: AutoTagInput,
  opts: { kind?: string; comprehensive?: boolean; role: ModelChoice },
): Promise<string | undefined> {
  try {
    const menu = (await loadScoredTagMenu(TAXONOMY_SINCE)).filter(isScoredTopic)
    if (menu.length === 0) return undefined

    const outcome = await chooseTags(
      {
        body: input.body,
        kind: opts.kind,
        comprehensive: opts.comprehensive,
        to: input.to,
        from: input.from,
        summary: input.summary,
        tagHistory: [],
        menu,
      },
      opts.role,
    )
    return outcome.tags.length > 0 ? outcome.tags.join('; ') : undefined
  } catch {
    return undefined
  }
}
