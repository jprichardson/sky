import type { SkyConfig } from '#shared/config/types.ts'
import { assert, test } from '#test'
import { type ConfigRow, type ConfigSnapshot, describeConfig } from './mod.ts'

const HOME = '/home/jane'
const PATH = `${HOME}/.sky/config.jsonc`

function configWith(overrides: Partial<SkyConfig> = {}): SkyConfig {
  return {
    version: 1,
    dir: `${HOME}/Sky`,
    userDataDir: `${HOME}/Sky-Data`,
    codeDir: `${HOME}/code/sky`,
    inputDir: `${HOME}/Desktop`,
    outputDir: `${HOME}/Desktop`,
    editor: 'code',
    openSavedIn: 'browser',
    categories: ['Professional', 'Personal'],
    commands: { dirs: [`${HOME}/sky-extras`], day: { start: ['day:sr:update'] } },
    bins: {},
    slack: { workspace: 'https://atlas.slack.com' },
    web: {},
    voice: {},
    experimental: {},
    ai: {
      models: {
        strong: 'anthropic/claude-sonnet-5',
        fast: 'openai/gpt-4o-mini',
        transcription: 'openai/gpt-4o-transcribe',
      },
      profiles: {},
    },
    server: { port: 9999 },
    nbfs: { layout: 'YYYY/W##/MM-DD' },
    ...overrides,
  }
}

const FILE = {
  text: '{ /* synthetic */ }',
  parsed: {
    version: 1,
    dir: '~/Sky',
    userDataDir: '~/Sky-Data',
    editor: 'code',
    commands: { dirs: ['~/sky-extras'] },
  } as Partial<SkyConfig>,
}

const snapshotWith = (overrides: Partial<ConfigSnapshot> = {}): ConfigSnapshot => ({
  path: PATH,
  home: HOME,
  config: configWith(),
  file: FILE,
  env: {},
  ...overrides,
})

const rowsByKey = (snapshot: ConfigSnapshot): Map<string, ConfigRow> =>
  new Map(
    describeConfig(snapshot)
      .sections.flatMap((section) => section.rows)
      .map((row) => [row.key, row]),
  )

test('settings view - contracts ~, applies env precedence over file/default, and falls back when file is missing', () => {
  const scratch = '/tmp/scratch-notebook'
  const view = describeConfig(snapshotWith({ config: configWith({ dir: scratch }), env: { SKY_DIR: scratch } }))
  const rows = rowsByKey(snapshotWith({ config: configWith({ dir: scratch }), env: { SKY_DIR: scratch } }))
  const missingFile = describeConfig(snapshotWith({ file: null, config: configWith({ editor: undefined, slack: {} }) }))
  const missingRows = new Map(missingFile.sections.flatMap((s) => s.rows).map((r) => [r.key, r]))

  assert({
    given: 'a config with SKY_DIR overriding file, file overriding default, and a missing-file snapshot',
    should:
      'contract home paths, attribute env > file > default accurately, exclude version row, and default all keys when missing',
    actual: [
      view.path,
      view.exists,
      rows.has('version'),
      rows.get('dir'),
      rows.get('userDataDir'),
      rows.get('inputDir'),
      rows.get('commands.dirs'),
      missingFile.exists,
      [...missingRows.values()].every((row) => row.source === 'default'),
      [missingRows.get('editor'), missingRows.get('slack.workspace')],
    ],
    expected: [
      '~/.sky/config.jsonc',
      true,
      false,
      { key: 'dir', value: scratch, source: 'env', via: 'SKY_DIR' },
      { key: 'userDataDir', value: '~/Sky-Data', source: 'file' },
      { key: 'inputDir', value: '~/Desktop', source: 'default' },
      { key: 'commands.dirs', value: ['~/sky-extras'], source: 'file' },
      false,
      true,
      [
        { key: 'editor', value: null, source: 'default' },
        { key: 'slack.workspace', value: null, source: 'default' },
      ],
    ],
  })
})

test('settings view - keeps unknown keys in Other and preserves dotted Google account keys', () => {
  const accountCategories = { 'jane.doe@example.com': 'Personal' as const }
  const config = configWith({
    google: { accountCategories },
    ...({ labs: { pond: 'on' } } as unknown as Partial<SkyConfig>),
  })
  const file = { text: FILE.text, parsed: { ...FILE.parsed, google: { accountCategories } } as Partial<SkyConfig> }
  const view = describeConfig(snapshotWith({ config, file }))
  const bare = describeConfig(snapshotWith())

  assert({
    given: 'an unclaimed labs key and a dotted Google account email',
    should: 'place unknown keys in Other, credit dotted Google keys to file, and omit Google when empty',
    actual: [
      view.sections.find((s) => s.id === 'other')?.rows,
      view.sections.find((s) => s.id === 'google')?.rows,
      bare.sections.some((s) => s.id === 'google'),
    ],
    expected: [
      [{ key: 'labs.pond', value: 'on', source: 'default' }],
      [{ key: 'google.accountCategories.jane.doe@example.com', value: 'Personal', source: 'file' }],
      false,
    ],
  })
})
