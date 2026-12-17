import { Pill, TagsInput } from '@mantine/core'
import { useState } from 'react'
import TagSet from '#shared/models/TagSet/mod.ts'
import { useCompletions } from '../frontmatter/rows.tsx'

export function PersonTags({ value, onChange }: { value: string[]; onChange: (tags: string[]) => void }) {
  const [search, setSearch] = useState('')
  const [editing, setEditing] = useState<string>()
  const options = useCompletions(search.trim() ? 'tags' : null, search, { dir: 'people' })
  return (
    <TagsInput
      label={
        <>
          Tags
          {value.length > 0 && (
            <span className="sky-people-tag-hint" aria-hidden="true">
              Select a tag to edit
            </span>
          )}
        </>
      }
      placeholder={value.length ? undefined : 'Add a tag'}
      value={value}
      onChange={onChange}
      searchValue={search}
      onSearchChange={setSearch}
      data={search.trim() ? [...new Set(options.map((option) => option.value))] : []}
      limit={5}
      splitChars={[';', ',']}
      acceptValueOnBlur
      maxLength={300}
      autoComplete="off"
      renderPill={({ option: { label: tag }, onRemove }) =>
        editing === tag ? (
          <input
            className="sky-people-tag-edit"
            aria-label={`Edit tag ${tag}`}
            defaultValue={tag}
            maxLength={300}
            autoFocus
            onFocus={(event) => event.currentTarget.select()}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || (event.key !== 'Escape' && event.key !== 'Enter')) return
              event.preventDefault()
              event.stopPropagation()
              if (event.key === 'Escape') event.currentTarget.value = tag
              event.currentTarget.blur()
            }}
            onBlur={(event) => {
              setEditing(undefined)
              const next = event.currentTarget.value.trim()
              if (next && next !== tag) {
                const updated = value.toSpliced(value.indexOf(tag), 1, ...next.split(';'))
                onChange([...TagSet.fromArray(updated)])
              }
            }}
          />
        ) : (
          <Pill
            withRemoveButton
            removeButtonProps={{ 'aria-label': `Remove tag ${tag}`, 'aria-hidden': false, tabIndex: 0 }}
            onRemove={onRemove}
            className="sky-people-tag"
          >
            <button
              type="button"
              aria-label={`Edit tag ${tag}`}
              title="Edit tag on this profile"
              onMouseDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation()
                setEditing(tag)
              }}
            >
              {tag}
            </button>
          </Pill>
        )
      }
    />
  )
}
