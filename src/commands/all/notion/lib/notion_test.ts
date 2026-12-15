import type { NotionTarget, NotionTeamspace } from '#lib/notion/mod.ts'
import { assert, test } from '#test'
import { columnsOf, rowsOf, schemaOf } from './columns.ts'
import { notionLink } from './page.ts'
import { type Finder, placeFor } from './place.ts'

test('notionLink normalizes page links and IDs and ignores collection references', () => {
  assert({
    given: 'a pasted link, a dashed page id, a bare id, and a data source reference',
    should: 'keep the link, turn page ids into Notion links, and return undefined for the reference',
    actual: [
      notionLink('https://app.notion.com/p/0123456789abcdef0123456789abcdef'),
      notionLink('01234567-89ab-cdef-0123-456789ABCDEF'),
      notionLink(' 0123456789abcdef0123456789abcdef '),
      notionLink('collection://0123456789abcdef'),
    ],
    expected: [
      'https://app.notion.com/p/0123456789abcdef0123456789abcdef',
      'https://www.notion.so/0123456789abcdef0123456789abcdef',
      'https://www.notion.so/0123456789abcdef0123456789abcdef',
      undefined,
    ],
  })
})

test('notion columns parse JSON properties, row lists, and CREATE TABLE schemas', () => {
  assert({
    given: 'columns, row lists, invalid JSON/shapes, and schema fragments',
    should: 'convert booleans to Notion marks, validate row shapes by position, and wrap CREATE TABLE once',
    actual: {
      columns: [
        columnsOf('{"Status": "Done", "Points": 3, "Owner": ["u-1"], "Done": true, "Late": false, "Note": null}'),
        columnsOf('["Done"]'),
        columnsOf('{"Status": {"name": "Done"}}'),
        columnsOf('Status: Done'),
      ],
      rows: [
        rowsOf('[{"Name": "Atlas", "date:Due:start": "2026-11-01"}, {"Name": "Beacon"}]'),
        rowsOf('{"Name": "Atlas"}'),
        rowsOf('[{"Name": "Atlas"}, "Beacon"]'),
        rowsOf('Atlas, Beacon'),
      ],
      schema: [
        schemaOf(undefined),
        schemaOf(`"Task" TITLE, "Status" SELECT('Todo':gray, 'Done':green)`),
        schemaOf(`("Task" TITLE, "Due" DATE)`),
        schemaOf(`CREATE TABLE ("Metric" TITLE)`),
      ],
    },
    expected: {
      columns: [
        { Status: 'Done', Points: 3, Owner: ['u-1'], Done: '__YES__', Late: '__NO__', Note: null },
        'The properties must be an object of column name to value, like {"Status": "Done"}.',
        'The properties must be an object of column name to value, like {"Status": "Done"}.',
        'The properties are not JSON: Status: Done',
      ],
      rows: [
        [{ Name: 'Atlas', 'date:Due:start': '2026-11-01' }, { Name: 'Beacon' }],
        'The rows must be a JSON list with one object per row, like [{"Name": "Atlas", "Status": "Done"}].',
        'Row 2 must be an object of column name to value, like {"Name": "Atlas"}.',
        'The rows are not JSON: Atlas, Beacon',
      ],
      schema: [
        'CREATE TABLE ("Name" TITLE)',
        `CREATE TABLE ("Task" TITLE, "Status" SELECT('Todo':gray, 'Done':green))`,
        'CREATE TABLE ("Task" TITLE, "Due" DATE)',
        'CREATE TABLE ("Metric" TITLE)',
      ],
    },
  })
})

const PAGE = 'https://app.notion.com/p/0123456789abcdef0123456789abcdef'
const TABLE = 'https://app.notion.com/p/fedcba9876543210fedcba9876543210'
const TWO_SOURCES = 'https://app.notion.com/p/00000000000000000000000000000002'
const VIEW = 'https://app.notion.com/p/00000000000000000000000000000003'

const teams: NotionTeamspace[] = [
  { id: 't-1', name: 'Engineering', joined: true },
  { id: 't-2', name: 'Engineering Ops', joined: true },
  { id: 't-3', name: 'Design', joined: false },
  { id: 't-4', name: 'Design', joined: true },
]

const finder: Finder = {
  target: async (id: string): Promise<NotionTarget> => {
    if (id === PAGE) return { kind: 'page', id: '0123456789abcdef0123456789abcdef', title: 'Atlas' }
    if (id === TABLE) return { kind: 'table', title: 'Atlas tasks', dataSources: [{ id: 'ds-1', titleColumn: 'Task' }] }
    if (id === TWO_SOURCES) return { kind: 'table', title: 'Roadmap', dataSources: [{ id: 'ds-2' }, { id: 'ds-3' }] }
    return { kind: 'other', ...(id === VIEW ? { title: 'Board' } : {}) }
  },
  teamspaces: async (query?: string) =>
    teams.filter((team) => !query || team.name.toLowerCase().includes(query.toLowerCase())),
}

test('placeFor resolves pages, tables, teamspaces, private defaults, and actionable ambiguity errors', async () => {
  assert({
    given:
      'blank, page link, table link, exact teamspace, multi-source table, view, joined duplicate, ambiguous, missing',
    should: 'return exact parent bindings or clear corrective messages',
    actual: [
      await placeFor(finder, '  '),
      await placeFor(finder, PAGE),
      await placeFor(finder, TABLE),
      await placeFor(finder, 'engineering'),
      await placeFor(finder, TWO_SOURCES),
      await placeFor(finder, VIEW),
      await placeFor(finder, 'Design'),
      await placeFor(finder, 'Eng'),
      await placeFor(finder, 'Finance'),
    ],
    expected: [
      { where: 'as a private page' },
      { parent: { page: '0123456789abcdef0123456789abcdef' }, where: 'under “Atlas”' },
      { parent: { dataSource: 'ds-1' }, where: 'as a row in “Atlas tasks”', titleColumn: 'Task' },
      { parent: { teamspace: 't-1' }, where: 'at the top of the Engineering teamspace' },
      '“Roadmap” has more than one data source. Pass the one the row belongs in: collection://ds-2, collection://ds-3.',
      'That link is not a Notion page or table (“Board”).',
      { parent: { teamspace: 't-4' }, where: 'at the top of the Design teamspace' },
      'More than one teamspace matches “Eng”: Engineering, Engineering Ops. Say which one.',
      'No teamspace is named “Finance”. Teamspaces you are in include Engineering, Engineering Ops, Design. ' +
        'To put it under a page instead, pass the page’s link.',
    ],
  })
})
