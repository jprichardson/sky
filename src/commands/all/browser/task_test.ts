import { spyOn } from 'bun:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import CommandContext from '#commands/lib/core/CommandContext.ts'
import CommandService from '#commands/lib/core/CommandService.ts'
import * as config from '#config'
import { ExistingBrowserSettingsStore } from '#lib/browser/existing/settings.ts'
import * as jev from '#lib/browser/jev/runJevTask.ts'
import * as reasoning from '#lib/browser/task/runTask.ts'
import * as folders from '#lib/browser/task/taskDir.ts'
import { PasswordManagerSettingsStore } from '#lib/credentials/passwordManagers.ts'
import * as loader from '#shared/config/loader.ts'
import { assert, test } from '#test'
import { scriptedBrowserModel } from '#test/browserTask.ts'
import BrowserTaskCommand from './task.ts'

test('browser:task agrees with the saved report and keeps downloads when work is incomplete', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-browser-command-'))
  const context = CommandContext.test(config)
  const tasks = new CommandService(context)
  const create = folders.createTaskDir
  const run = reasoning.runBrowserTask
  const dirs = spyOn(folders, 'createTaskDir').mockImplementation((now, objective) => create(now, objective, root))
  const existing = spyOn(ExistingBrowserSettingsStore.prototype, 'read').mockResolvedValue(undefined)
  const passwords = spyOn(PasswordManagerSettingsStore.prototype, 'read').mockResolvedValue({
    version: 1,
    sources: [],
    destination: null,
  })
  const settings = spyOn(loader, 'readSkyConfigFile').mockReturnValue(null)
  const driver = spyOn(reasoning, 'runBrowserTask')
  const experimental = spyOn(jev, 'runJevTask')
  const command = new BrowserTaskCommand()
  const check = async (outcome: string, status: string, downloaded: boolean) => {
    const result = await command.run({
      context,
      tasks,
      args: { objective: 'Check the Atlas documents.', uploadFile: undefined, uploadOrigin: undefined },
      rawArgs: { _: [] },
    })
    const data = result.data as { dir: string; outcome: string; report: string; files: string[] }
    const saved = await readFile(path.join(data.dir, 'report.md'), 'utf8')
    const trace = await readFile(path.join(data.dir, 'trace.jsonl'), 'utf8')
    const end = JSON.parse(trace.trim().split('\n').at(-1)!)
    assert({
      given: `a task ending as ${outcome} after driver and file checks`,
      should: 'flush the final outcome to the trace without the task details',
      actual: [end.kind, end.outcome, trace.includes('Atlas')],
      expected: ['end', outcome, false],
    })
    const files = downloaded ? [path.join(data.dir, 'files', 'Atlas.pdf')] : []
    assert({
      given: `a browser task ending as ${outcome}`,
      should: 'return the same status, report and files that were saved to disk',
      actual: [
        result.status,
        data.outcome,
        saved.includes(`\noutcome: ${outcome}\n`),
        saved.includes(data.report),
        data.files,
        files.every((file) => saved.includes(file)),
        saved.includes('console-1.log'),
      ],
      expected: [status, outcome, true, true, files, true, false],
    })
  }
  try {
    for (const outcome of ['completed', 'partial', 'blocked', 'failed'] as const) {
      driver.mockImplementation(async (options) => {
        await writeFile(path.join(options.filesDir, 'Atlas.pdf'), 'Example')
        await writeFile(path.join(options.filesDir, 'console-1.log'), 'Diagnostic')
        if (outcome === 'failed') throw new Error('Browser disconnected.')
        return run({
          ...options,
          browser: {
            listTools: async () => [{ name: 'browser_snapshot', inputSchema: { type: 'object', properties: {} } }],
            callTool: async () => ({ content: [{ type: 'text', text: 'Atlas documents' }], isError: false }),
            close: async () => {},
          },
          model: scriptedBrowserModel([
            { name: 'browser_snapshot' },
            { name: 'finish_task', input: { outcome, report: 'Atlas document report.' } },
          ]),
        })
      })
      await check(outcome, outcome === 'completed' ? 'success' : outcome === 'failed' ? 'error' : 'fail', true)
    }
    settings.mockReturnValue({ text: '', parsed: { experimental: { jevBrowser: true } } })
    for (const outcome of ['done', 'blocked', 'stopped', 'out_of_steps'] as const) {
      experimental.mockResolvedValue({
        outcome,
        readingOutcome: outcome === 'done' ? 'blocked' : 'completed',
        report: 'The Atlas document could not be verified.',
        files: [],
        downloads: [],
        steps: [],
        history: [],
        usage: {
          jevRequests: 0,
          jevInputTokens: 0,
          jevMs: 0,
          typingCalls: 0,
          typingInput: 0,
          typingOutput: 0,
          adviserCalls: 0,
          adviserInput: 0,
          adviserOutput: 0,
          adviserMs: 0,
        },
      })
      await check(outcome === 'done' || outcome === 'blocked' ? 'blocked' : 'partial', 'fail', false)
    }
  } finally {
    experimental.mockRestore()
    driver.mockRestore()
    settings.mockRestore()
    passwords.mockRestore()
    existing.mockRestore()
    dirs.mockRestore()
    await rm(root, { recursive: true, force: true })
  }
})
