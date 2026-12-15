import * as path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import * as p from '@clack/prompts'
import colors from 'picocolors'
import { Arg, categoryComplete, Command, CommandPlatform, CommandResult, Flag } from '#commands/mod.ts'
import type { CommandArgs, CommandDescription, InferParams } from '#commands/mod.ts'
import { DIR_DECISIONS } from '#config'
import { openEditor } from '#lib/shell/openEditor.ts'
import { exists, readTextFile, walk } from '#shared/fs/mod.ts'
import DecisionDocument from '#shared/models/Decision/mod.ts'
import { fetchNow, readDay } from '#shared/nbfs/mod.ts'
import ZonedDateTime from '#universal/dates/nbdt/ZonedDateTime/mod.ts'
import { decidedText, fileDecision } from './lib/settle.ts'
import { logDecision } from './lib/write.ts'

const params = {
  name: Arg.string('Name/slug of the decision to decide', { optional: true }),
  when: Flag.plainDateTime('Decide at a past date/time (e.g., 2026-01-20 14:00)', {
    short: 'w',
    optional: true,
  }),
  category: categoryComplete(),
}

type Params = InferParams<typeof params>
type Result = { file: string; name: string }

declare module '#commands/lib/core/CommandTypesRegistry.ts' {
  interface CommandTypesRegistry {
    'decisions:decide': {
      params: Params
      result: Result
    }
  }
}

interface PendingDecision {
  name: string
  title: string
  path: string
}

/**
 * Find all pending decisions in year/pending/ directories
 */
async function findPendingDecisions(decisionsDir = DIR_DECISIONS): Promise<PendingDecision[]> {
  const pending: PendingDecision[] = []

  if (!(await exists(decisionsDir))) {
    return pending
  }

  // Walk only pending directories: decisions/YYYY/pending/
  for await (const entry of walk(decisionsDir, { exts: ['.md'], includeDirs: false })) {
    if (entry.name === '.gitkeep') continue
    if (!entry.path.includes('/pending/')) continue

    try {
      const content = await readTextFile(entry.path)
      const decision = DecisionDocument.fromMarkdown(content)

      if (decision.isPending) {
        const titleMatch = content.match(/^#\s+(.+)$/m)
        const title = titleMatch ? titleMatch[1] : decision.name

        pending.push({ name: decision.name, title, path: entry.path })
      }
    } catch {
      // Skip files that can't be parsed
    }
  }

  return pending
}

/**
 * Find a specific pending decision by name
 */
async function findPendingDecision(name: string, decisionsDir = DIR_DECISIONS): Promise<PendingDecision | null> {
  if (!(await exists(decisionsDir))) {
    return null
  }

  for await (const entry of walk(decisionsDir, { exts: ['.md'], includeDirs: false })) {
    if (entry.name === '.gitkeep') continue
    if (!entry.path.includes('/pending/')) continue

    try {
      const content = await readTextFile(entry.path)
      const decision = DecisionDocument.fromMarkdown(content)

      if (decision.name === name) {
        const titleMatch = content.match(/^#\s+(.+)$/m)
        const title = titleMatch ? titleMatch[1] : decision.name

        return { name: decision.name, title, path: entry.path }
      }
    } catch {
      // Skip files that can't be parsed
    }
  }

  return null
}

export default class DecisionsDecideTask extends Command {
  static override description: CommandDescription = {
    name: 'decisions:decide',
    description: 'Mark a decision as decided and record the decision.',
    descriptionLong: [
      'Marks a pending decision as decided by:',
      '1. Recording what was decided in the ## Decision section',
      '2. Setting the decided timestamp',
      '3. Moving the file from pending/ to decided/',
    ],
    usage: [
      'sky decisions:decide                              # Interactive selection',
      'sky decisions:decide my-decision                  # Decide by name',
      'sky decisions:decide --when "2026-01-20 14:00"    # Decide at a past date/time',
      'sky decisions:decide --category Personal           # Set day item category',
    ],
    params,
  }

  async run({ args, context }: CommandArgs<Params>): Promise<CommandResult<Result>> {
    const { output } = context
    const decisionsDir = context.config?.DIR_DECISIONS ?? DIR_DECISIONS
    const timeDir = context.config?.DIR_TIME
    let { name, category, when } = args

    p.intro(colors.bold(colors.cyan('Decide')))

    // If no name provided, list pending decisions and let user pick
    if (!name) {
      const pending = await findPendingDecisions(decisionsDir)

      if (pending.length === 0) {
        output.log('No pending decisions found.')
        return CommandResult.fail('No pending decisions')
      }

      const selected = await p.select({
        message: 'Which decision have you made?',
        options: pending.map((d) => ({
          value: d.name,
          label: d.name,
          hint: d.title,
        })),
      })

      if (p.isCancel(selected)) {
        p.cancel('Cancelled')
        return CommandResult.fail('User cancelled')
      }

      name = selected as string
    }

    // Find the decision in pending/
    const decision = await findPendingDecision(name, decisionsDir)

    if (!decision) {
      output.error(`Pending decision "${name}" not found.`)
      return CommandResult.fail(`Pending decision "${name}" not found`)
    }

    // Read the decision file
    const content = await readTextFile(decision.path)
    const decisionDoc = DecisionDocument.fromMarkdown(content)

    if (decisionDoc.yamlError || !decisionDoc.isPending || decisionDoc.yaml.decided) {
      output.error(`Check "${name}" in ${decision.path}. It is already decided or its YAML is invalid.`)
      return CommandResult.fail('The decision could not be saved.')
    }

    // Build the decided ZonedDateTime: from --when + day's TZ, or fetchNow()
    const now = await fetchNow({ timeDir }).catch(() => new ZonedDateTime())
    let decidedAt: ZonedDateTime
    if (when) {
      const dayDate = when.plainDate
      try {
        const dayDoc = await readDay(dayDate, timeDir)
        decidedAt = new ZonedDateTime(when, dayDoc.timezone)
      } catch {
        // Day file may not exist for that date; fall back to default TZ
        decidedAt = new ZonedDateTime(when, now.timezone)
      }
    } else {
      decidedAt = now
    }

    // Prompt for what was decided
    const whenLabel = when ? colors.yellow(`(deciding as of ${decidedAt.toString()})`) : ''
    const decisionText = await p.text({
      message: `What did you decide? ${whenLabel}\n`,
      placeholder: 'Enter the decision...',
      validate: (value) => {
        if (!value.trim()) return 'Please describe the decision'
      },
    })

    if (p.isCancel(decisionText)) {
      p.cancel('Cancelled')
      return CommandResult.fail('User cancelled')
    }

    const day = decidedAt.plainDateTime.plainDate
    const newPath = path.join(
      decisionsDir,
      String(day.year),
      'decided',
      day.ymd.slice(5, 7),
      path.basename(decision.path),
    )
    try {
      const text = decidedText(content, { decision: decisionText.trim() }, decidedAt, now.plainDateTime.plainDate.ymd)
      await fileDecision(decision.path, content, newPath, text)
    } catch (error) {
      return CommandResult.fail(`Could not save “${decision.title}”. ${(error as Error).message}`)
    }
    output.log(colors.green(`Decided: ${newPath}`))
    const { dayItem, dayItemWarning } = await logDecision(
      {
        name: decision.name,
        title: decision.title,
        decision: decisionText,
        category,
        now: decidedAt,
      },
      timeDir,
    )
    output.log(dayItemWarning ? colors.yellow(dayItemWarning) : colors.gray(`Added to ${category}: ${dayItem}`))

    // Open in editor
    if (context.platform === CommandPlatform.Console) {
      try {
        openEditor([{ file: newPath }])
        await delay(500)
      } catch {
        // Editor opening is best-effort
      }
    }

    p.outro(colors.green(`Decision "${name}" marked as decided`))

    return CommandResult.success({ file: newPath, name: decision.name })
  }
}
