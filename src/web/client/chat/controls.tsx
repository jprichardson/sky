import { Button, Select } from '@mantine/core'
import { useId } from 'react'
import type { ModelChoice, ThreadSettings } from '#service/handler/chat/mod.ts'
import { effortLabel } from '#universal/ai/effort.ts'
import { EffortControl } from '../lib/effortControl.tsx'
import { roleHref } from '../settings/models/routes.ts'
import type { Chat } from './chat.tsx'
import { useChatDefault } from './useChatDefault.ts'
import './chatControls.css'

/** Retain named presets while folding built-in variants that differ only by effort. */
function pickerChoices(settings: ThreadSettings): ModelChoice[] {
  const selected = new Map<string, ModelChoice>()
  for (const choice of settings.model.choices) {
    const key = choice.builtin && choice.group ? choice.group : choice.name
    const prior = selected.get(key)
    if (
      !prior ||
      choice.name === settings.model.current ||
      (prior.name !== settings.model.current && choice.name === settings.model.default)
    )
      selected.set(key, choice)
  }
  return [...selected.values()]
}

export function ChatControls({
  chat,
  open,
  onOpenChange,
}: {
  chat: Chat
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const panelId = useId()
  const { settings } = chat.state
  const preference = useChatDefault(chat)
  if (!settings) return null
  const current = settings.model.choices.find((choice) => choice.name === settings.model.current)
  const effort = settings.effort && settings.effort !== 'default' ? settings.effort : (current?.effort?.default ?? null)
  const locked = settings.modelSettingsLocked || chat.state.inherited > 0
  const disabled = locked || chat.state.phase !== 'idle' || chat.tuning || preference.busy
  const choices = pickerChoices(settings)
  const providers = [...new Set(choices.map((choice) => choice.provider))]
  const shortcut = preference.available && (
    <div className="sky-chat-default" data-transient={preference.transient || undefined}>
      {preference.undo && <span role="status">Default updated</span>}
      <Button
        type="button"
        size="compact-xs"
        variant="primary-quiet"
        disabled={chat.tuning}
        loading={preference.busy}
        title={
          preference.undo ? 'Restore the previous default for new chats' : 'Use this model and effort for new chats'
        }
        onClick={() => void preference.save()}
        onMouseEnter={() => preference.setHovered(true)}
        onMouseLeave={() => preference.setHovered(false)}
        onFocus={(event) => preference.setFocused(event.currentTarget.matches(':focus-visible'))}
        onBlur={() => preference.setFocused(false)}
      >
        {preference.undo ? 'Undo' : open ? 'Make default for new chats' : 'Make default'}
      </Button>
    </div>
  )
  return (
    <div className="sky-chat-controls" data-expanded={open}>
      <div className="sky-chat-controls-surface">
        <div className="sky-chat-controls-summary">
          <button
            type="button"
            className="sky-chat-controls-toggle"
            aria-label="Chat settings"
            aria-expanded={open}
            aria-controls={panelId}
            onClick={() => onOpenChange(!open)}
          >
            <svg
              className="sky-chat-controls-icon"
              viewBox="0 0 20 20"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              aria-hidden="true"
            >
              <path d="M3 5h3m4 0h7M3 15h7m4 0h3" />
              <circle cx="8" cy="5" r="2" />
              <circle cx="12" cy="15" r="2" />
            </svg>
            <span className="sky-chat-controls-model">{current?.label ?? settings.model.current}</span>
            <span className="sky-chat-controls-dot" aria-hidden="true">
              ·
            </span>
            <span>{effort ? `${effortLabel(effort)} effort` : 'Default effort'}</span>
            <svg
              className="sky-chat-controls-caret"
              viewBox="0 0 12 12"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              aria-hidden="true"
            >
              <path d="m3 4.5 3 3 3-3" />
            </svg>
          </button>
          {!open && preference.collapsed && shortcut}
        </div>
        <section id={panelId} className="sky-chat-controls-panel" aria-label="Chat settings" hidden={!open}>
          <div className="sky-chat-controls-fields">
            <div className="sky-chat-model-field">
              <span>Model</span>
              <div className="sky-chat-model-picker">
                <Select
                  aria-label="Model"
                  value={settings.model.current}
                  disabled={disabled}
                  data={providers.map((provider) => ({
                    group: provider,
                    items: choices
                      .filter((choice) => choice.provider === provider)
                      .map((choice) => ({
                        value: choice.name,
                        label: choice.builtin === false ? `${choice.name} · ${choice.label}` : choice.label,
                      })),
                  }))}
                  onChange={(value) => {
                    if (value) void chat.setModel(value)
                  }}
                  allowDeselect={false}
                  checkIconPosition="left"
                />
                {open && shortcut}
              </div>
            </div>
            <div className="sky-chat-effort-field">
              <span>Effort</span>
              <EffortControl
                key={settings.model.current}
                value={effort}
                levels={current?.effort?.levels ?? []}
                disabled={disabled}
                inherited={!settings.effort || settings.effort === 'default'}
                resetLabel="Use preset default"
                onChange={(value) => chat.setEffort(value ?? 'default')}
              />
            </div>
          </div>
          <p className="sky-chat-controls-note sky-chat-controls-lock">
            {locked
              ? 'Model and effort are fixed for this chat and its branches. Start a new chat to change them.'
              : 'These settings become fixed after your first message, including in branches.'}
          </p>
        </section>
      </div>
      {chat.tuningError && (
        <p className="sky-chat-controls-error" role="alert">
          {chat.tuningError}
        </p>
      )}
      {preference.error && (
        <p className="sky-chat-controls-error" role="alert">
          {preference.error} <a href={roleHref('chat')}>Review new chat settings</a>
        </p>
      )}
    </div>
  )
}

export function TemporaryControl({ chat }: { chat: Chat }) {
  const settings = chat.state.settings
  if (!settings) return null
  return (
    <button
      type="button"
      className="sky-chat-temporary"
      role="switch"
      aria-label="Temporary chat"
      aria-checked={!settings.saves}
      disabled={chat.state.phase !== 'idle' || chat.tuning}
      onClick={() => void chat.setSaves(!settings.saves)}
      title={
        settings.saves
          ? 'Save this chat when you close it.'
          : 'No filed transcript or memories. Discard removes its temporary recovery copy.'
      }
    >
      <span className="sky-chat-temporary-track" aria-hidden="true">
        <span />
      </span>
      Temporary
    </button>
  )
}
