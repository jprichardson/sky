import colors from 'picocolors'
import { formatEntityContext, gatherEntityContext } from '#commands/all/ai/context/_entityContext.ts'
/**
 * ai:research — a fresh-context research subagent over the notebook.
 *
 * Takes a self-contained question, explores the notebook with a closed set
 * of read-only tools (GraphQL queries, document reads, person lookup), and
 * returns a bounded findings report plus the source paths it actually
 * surfaced. Chat callers supply the model, standing instructions and reading
 * budget for the research through the tool host.
 *
 * The search runs as one agent per part of the notebook, all at once (see
 * lib/sources.ts and lib/fanOut.ts), and one tool-less call merges their
 * reports into the report the caller reads (lib/merge.ts). Each agent is a
 * ChatEngine mission turn (lib/agent.ts).
 *
 * A part whose agent was stopped with something left to read comes back in
 * `unfinished` with what is left, and the caller can run research again on
 * just that part (`parts`).
 */
import { AIChatTool } from '#commands/lib/AIChatTool.ts'
import { Arg, Command, CommandResult, Flag } from '#commands/mod.ts'
import type { CommandArgs, CommandDescription, InferParams, InferParamsInput } from '#commands/mod.ts'
import { logAIError } from '#shared/ai/errorLog.ts'
import { getProfile, resolveProfile, type ProfileName } from '#shared/ai/models.ts'
import { ratioFor } from '#shared/ai/tokenRatio.ts'
import { inVoiceCall } from '#shared/ai/voiceCall.ts'
import { DIR_AI_MEMORY } from '#shared/config.ts'
import { readTextFile } from '#shared/fs/mod.ts'
import { researchContext, type ResearchContext } from '#shared/models/Chat/researchContext.ts'
import { loadMemories, renderVocabularyBlock } from '#shared/models/Memory/mod.ts'
import { readPromptFile } from '#shared/prompts/load.ts'
import { renderPromptFile } from '#shared/prompts/mod.ts'
import { timingLine, type TimingSummary } from '#shared/timing/summary.ts'
import { REPLY_TOKENS } from '#universal/ai/readingBudget.ts'
import { researchBudget } from './lib/budget.ts'
import { runResearch, type UnfinishedPart } from './lib/fanOut.ts'
import { describeCall } from './lib/narrate.ts'
import { RESEARCH_SOURCES, researchSources } from './lib/sources.ts'

// -----------------------------------------------------------------------------
// Params
// -----------------------------------------------------------------------------

/** Each part by the id a caller names it with, and what it holds. */
const PARTS = RESEARCH_SOURCES.map((source) =>
  source.label === source.id ? source.id : `${source.id} (${source.label})`,
).join('; ')

const params = {
  question: Arg.string(
    'The research question, including task-specific constraints — the conversation is not inherited',
  ),
  purpose: Flag.string('What the caller is doing and why the answer matters — shapes what the report emphasizes', {
    short: 'p',
    optional: true,
  }),
  parts: Flag.stringArray(
    `Search only these parts of the notebook instead of all of them, to follow up on parts an earlier report left unfinished. The parts: ${PARTS}`,
    { optional: true, parse: (raw) => raw.split(',') },
  ),
}

type Params = InferParams<typeof params>

interface Result {
  timing?: TimingSummary
  /** The findings report — the answer, key facts with inline paths, and a coverage line. */
  digest: string
  /** Notebook-relative paths of every document the run surfaced to the model. */
  sources: string[]
  /** Parts stopped with something left to read, or failed, when there are any: what a follow-up call is about. */
  unfinished?: UnfinishedPart[]
}

declare module '#commands/lib/core/CommandTypesRegistry.ts' {
  interface CommandTypesRegistry {
    'ai:research': { params: Params; paramsIn: InferParamsInput<typeof params>; result: Result }
  }
}

// -----------------------------------------------------------------------------
// Constants
// -----------------------------------------------------------------------------

const SOL_ULTRAFAST = 'default-gpt-6.1-sol-ultrafast' satisfies ProfileName

const PROMPT_FILE = new URL('./prompts/research.prompt.md', import.meta.url).pathname
const MERGE_PROMPT_FILE = new URL('./prompts/merge.prompt.md', import.meta.url).pathname
const SCHEMA_FILE = new URL('../../../../_shared-ts/models/DomainCollection/query/schema.graphql', import.meta.url)
  .pathname

/**
 * A typed chat's research runs on the chat's model as the chat runs it, its output limit included: research sets
 * none of its own there. An output limit counts the model's thinking as well as its words, and under a 16k limit a
 * chat at a high effort spent all of it thinking in the merge and wrote no report.
 * A voice call can use the tools of an existing text chat, so its execution context takes precedence.
 */
export function researchModels(parent: ResearchContext | undefined) {
  if (parent && !inVoiceCall()) return { agents: parent.model, merge: parent.model, tokenRatio: parent.tokenRatio }

  const profile = getProfile(SOL_ULTRAFAST)
  return {
    agents: resolveProfile(profile, { effort: 'low', maxOutputTokens: REPLY_TOKENS }),
    merge: resolveProfile(profile, { effort: 'medium', maxOutputTokens: REPLY_TOKENS }),
    tokenRatio: ratioFor(profile.model),
  }
}

// -----------------------------------------------------------------------------
// Command
// -----------------------------------------------------------------------------

@AIChatTool({ needsApproval: false })
export default class AiResearchTask extends Command {
  static override description: CommandDescription = {
    name: 'ai:research',
    description:
      'Research the notebook for something the provided context does not cover: a person, org, project, or event you cannot ground; a claim to verify; anything you would otherwise call "not in my context". A separate agent with NO view of this conversation searches the notebook (queries, document reads, person files) and returns a findings report with source paths. Write a self-contained question and put what the user is doing in `purpose`. Not for things already in context, general knowledge, or the web. Carry the report\'s key facts into your reply — the raw result does not survive a resumed session. When the result lists a part of the notebook under `unfinished`, its search was stopped with something left to read, named in `left`, or it failed. If what is left matters to the answer, call again with a question about what is left and that part in `parts`: each call reads with fresh room.',
    descriptionLong: [
      'Runs a fresh-context research agent over the notebook: it writes its',
      'own queries against the notebook schema, reads documents, and looks up',
      'people, then reports findings with the paths it drew on. Read-only —',
      'it creates and changes nothing.',
    ],
    usage: [
      'sky ai:research "Who is Jane Doe and how have we worked with her?"',
      'sky ai:research "What is the history of the Atlas project?" -p "Preparing a status update"',
      'sky ai:research "What did Jane Doe write about pricing in November?" --parts messages',
    ],
    params,
  }

  async run({ args, context, tasks }: CommandArgs<Params>): Promise<CommandResult<Result>> {
    const { config, output } = context
    const { question, purpose } = args
    const parent = researchContext.getStore()
    const { agents, merge, tokenRatio } = researchModels(parent)
    const budget = researchBudget(parent?.contextTokens, agents.contextWindow, tokenRatio)
    if (budget.readingTokens === 0) return CommandResult.fail('Notebook research is disabled by the reading budget.')
    if (typeof agents.model === 'string') return CommandResult.fail('Research requires a resolved model profile.')
    let searched: ReturnType<typeof researchSources>
    try {
      searched = researchSources(args.parts)
    } catch (err) {
      return CommandResult.fail((err as Error).message)
    }

    // The query rules the chat's writer follows — entity names, tags, the
    // learned vocabulary — render here too, so research searches the same way.
    const [template, mergeTemplate, schema, entityCtx, memories] = await Promise.all([
      readPromptFile(PROMPT_FILE),
      readPromptFile(MERGE_PROMPT_FILE),
      readTextFile(SCHEMA_FILE),
      gatherEntityContext(config as Record<string, unknown>),
      loadMemories(DIR_AI_MEMORY),
    ])
    // Rendered once: every agent gets the same instructions, so their later steps share one prompt-cache prefix.
    const { output: systemPrompt } = renderPromptFile(template, 'research.prompt.md', {
      context: {
        notebookDate: context.notebookNow.date,
        notebookTime: context.notebookNow.time,
        notebookTimezone: context.notebookNow.timezone,
      },
      user: { schema },
      entities: { block: formatEntityContext(entityCtx) },
      memory: { vocabulary: renderVocabularyBlock(memories) },
    })
    const { output: mergePrompt } = renderPromptFile(mergeTemplate, 'merge.prompt.md', {
      context: {
        notebookDate: context.notebookNow.date,
        notebookTime: context.notebookNow.time,
        notebookTimezone: context.notebookNow.timezone,
      },
    })

    const parts = searched.map((source) => source.id)
    output.log(
      colors.dim(
        parts.length === 1
          ? `  Searching ${parts[0]}`
          : `  Searching ${parts.slice(0, -1).join(', ')} and ${parts.at(-1)} at once`,
      ),
    )
    try {
      const outcome = await runResearch({
        question,
        purpose,
        model: { ...agents, model: agents.model },
        mergeModel: merge,
        budget,
        sources: searched,
        instructions: [parent?.instructions ?? '', systemPrompt],
        mergeInstructions: mergePrompt,
        tools: { tasks, baseDir: config.DIR_BASE as string, today: context.notebookNow.plainDateTime.plainDate },
        // The caller's Stop (an ended voice call, a stopped chat turn) ends every agent and the merge with it.
        signal: context.signal,
        shouldWrapUp: parent?.shouldWrapUp,
        onEvent: (event) => {
          // Each call in full, indented under the run: the web page reads the arrow as a call and shows it as a card.
          if (event.type === 'tool-call') {
            const told = describeCall(event.toolName, event.input)
            output.log(colors.dim(told.replace(/^/gm, '  ')))
          }
        },
      })
      // A stopped run returns no report: what its agents had so far is never passed off as a finished one.
      if (outcome.status === 'stopped' || context.signal?.aborted) return CommandResult.fail('Research stopped.')
      for (const { source, message } of outcome.failures)
        await logAIError({ source: 'ai:research', stage: `turn:${source.id}`, message, question })
      if (outcome.status === 'failed') {
        if (outcome.stage === 'merge')
          await logAIError({ source: 'ai:research', stage: 'merge', message: outcome.message, question })
        return CommandResult.fail(outcome.message)
      }

      const { digest, sources, timing, unfinished } = outcome
      output.log('')
      output.log(digest)
      if (sources.length > 0) {
        output.log('')
        output.log(colors.dim(`Sources (${sources.length}):`))
        for (const s of sources) output.log(colors.dim(`  ${s}`))
      }
      // Plain words: the chat page's one-line summary of a run is written from these lines.
      for (const { part, status, left } of unfinished)
        output.log(
          colors.dim(
            status === 'failed'
              ? `${part} was not searched: its search failed`
              : `More to read in ${part}: ${left ?? 'it ran out of reading room before saying what'}`,
          ),
        )
      if (unfinished.length > 0)
        output.log(colors.dim(`To read it, ask again with --parts ${unfinished.map(({ part }) => part).join(',')}`))
      output.log(colors.dim(`Timing: ${timingLine(timing)}`))
      return CommandResult.success({ digest, sources, timing, ...(unfinished.length > 0 ? { unfinished } : {}) })
    } catch (err) {
      if (context.signal?.aborted) return CommandResult.fail('Research stopped.')
      const message = (err as Error).message ?? String(err)
      await logAIError({ source: 'ai:research', stage: 'turn', message, question })
      return CommandResult.fail(message)
    }
  }
}
