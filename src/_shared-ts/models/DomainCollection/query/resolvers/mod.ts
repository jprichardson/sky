/**
 * GraphQL resolvers for DomainCollection queries.
 *
 * These resolvers implement the schema.graphql types and can be used by:
 * - CLI tasks (markdown:sel) via direct execution
 * - Service (server) via graphql-yoga
 *
 * Each entity owns one module beside this one, holding its filter type, its
 * matcher, its document mapper and its resolver spec together. `shared.ts` holds
 * what they have in common — the repeated filter mixins, the field readers, the
 * Day index and the generic list resolver. Adding an entity is a new file plus
 * one line in the object returned below.
 */

import { isLocatedIn, placesNamed } from '#lib/places/locations.ts'
import type MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import DomainCollection from '../../mod.ts'
import { createNameResolver } from '../nameResolver.ts'
import chat from './chat.ts'
import day from './day.ts'
import decision from './decision.ts'
import document from './document.ts'
import goal from './goal.ts'
import idea from './idea.ts'
import journal from './journal.ts'
import meeting from './meeting.ts'
import message from './message.ts'
import note from './note.ts'
import org from './org.ts'
import person from './person.ts'
import place from './place.ts'
import project from './project.ts'
import recap from './recap.ts'
import { type ResolverContext, createDayLookup, getDateForDocument, listResolver } from './shared.ts'
import streak from './streak.ts'
import tracking from './tracking.ts'
import video from './video.ts'

// Filter types (match schema.graphql inputs), re-exported so callers keep a
// single import site for the query layer's contract.
export type { ChatFilter } from './chat.ts'
export type { DayFilter } from './day.ts'
export type { DecisionFilter } from './decision.ts'
export type { DocumentFilter } from './document.ts'
export type { GoalFilter } from './goal.ts'
export type { IdeaFilter } from './idea.ts'
export type { JournalFilter } from './journal.ts'
export type { MeetingFilter } from './meeting.ts'
export type { MessageFilter } from './message.ts'
export type { NoteFilter } from './note.ts'
export type { OrgFilter } from './org.ts'
export type { PersonFilter } from './person.ts'
export type { PlaceFilter } from './place.ts'
export type { ProjectFilter } from './project.ts'
export type { RecapFilter } from './recap.ts'
export type { StreakFilter } from './streak.ts'
export type { TrackingFilter } from './tracking.ts'
export type { VideoFilter } from './video.ts'

export interface DomainResolverOptions {
  /** Lowercase transcript text by document path for callers that have already resolved readable attachments. */
  transcripts?: ResolverContext['transcripts']
  /**
   * Interaction-score lookup for fuzzy person-name resolution (raw name in,
   * score out). The notebook service supplies this from its ScoringStore so
   * informal references ("James") resolve to the most-interacted-with match.
   */
  scoreFor?: (name: string) => number
}

/**
 * Create GraphQL resolvers for DomainCollection queries.
 *
 * Note: These use the buildSchema + rootValue signature where functions
 * receive (args, context, info) directly, NOT (parent, args, context, info).
 */
export function createDomainResolvers(store: MarkdownStore, options: DomainResolverOptions = {}) {
  const domain = DomainCollection.fromStore(store)

  // Day index for resolving meeting.day, message.day, journal.day, ...
  const lookupDay = createDayLookup(domain)

  const located = new Map<string, { version: number; places: string[] }>()
  const ctx: ResolverContext = {
    domain,
    transcripts: options.transcripts,
    // Resolve a name to all known aliases via PeopleStore, with token + score
    // fallback for informal references. e.g., "JW" → ["James Robert Wheeler",
    // "JW", "Jim Wheeler"]; "James" → the highest-scored James's names.
    resolveNames: createNameResolver(store.people, { scoreFor: options.scoreFor }),
    dayFor(doc, path) {
      const dateStr = getDateForDocument(doc, path)
      return dateStr ? lookupDay(dateStr) : null
    },
    isLocatedIn(location, place) {
      // A place's name is read once per query, not once per document
      let hit = located.get(place)
      if (!hit || hit.version !== store.version) {
        hit = { version: store.version, places: placesNamed(store.places, place) }
        if (located.size >= 100) located.clear()
        located.set(place, hit)
      }
      return isLocatedIn(store.places, location, hit.places)
    },
    scoreOfPerson(doc) {
      const scoreFor = options.scoreFor
      if (!scoreFor) return 0
      const raw = doc.yaml['name']
      const names = (Array.isArray(raw) ? raw : [raw]).filter((name): name is string => typeof name === 'string')
      return Math.max(0, ...names.map(scoreFor))
    },
  }

  return {
    meetings: listResolver(meeting, ctx),
    messages: listResolver(message, ctx),
    videos: listResolver(video, ctx),
    recaps: listResolver(recap, ctx),
    people: listResolver(person, ctx),
    orgs: listResolver(org, ctx),
    projects: listResolver(project, ctx),
    decisions: listResolver(decision, ctx),
    goals: listResolver(goal, ctx),
    ideas: listResolver(idea, ctx),
    streaks: listResolver(streak, ctx),
    tracking: listResolver(tracking, ctx),
    places: listResolver(place, ctx),
    days: listResolver(day, ctx),
    journals: listResolver(journal, ctx),
    chats: listResolver(chat, ctx),
    notes: listResolver(note, ctx),
    documents: listResolver(document, ctx),
  }
}
