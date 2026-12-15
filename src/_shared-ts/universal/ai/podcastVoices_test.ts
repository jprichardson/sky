import { assert, test } from '#test'
import {
  DEFAULT_PODCAST_VOICES,
  isPodcastVoice,
  PODCAST_VOICE_CATALOG,
  podcastVoiceInfo,
  resolvePodcastVoices,
} from './podcastVoices.ts'

test('podcast voice catalog has unique names and valid defaults', () => {
  const names = PODCAST_VOICE_CATALOG.map((voice) => voice.name)
  assert({
    given: 'the built-in Google TTS voice catalog',
    should: 'have unique voice names and distinct-gender defaults present in the catalog',
    actual: [
      new Set(names).size === names.length,
      podcastVoiceInfo(DEFAULT_PODCAST_VOICES.A)?.gender,
      podcastVoiceInfo(DEFAULT_PODCAST_VOICES.B)?.gender,
    ],
    expected: [true, 'female', 'male'],
  })
})

test('resolvePodcastVoices accepts valid voices and falls back to defaults for invalid input', () => {
  assert({
    given: 'missing, partial, valid, and unknown voice overrides',
    should: 'keep valid names and fall back to defaults otherwise',
    actual: [
      resolvePodcastVoices(),
      resolvePodcastVoices({ A: 'Kore' }),
      resolvePodcastVoices({ A: 'Puck', B: 'Sulafat' }),
      resolvePodcastVoices({ A: 'Unknown', B: 42 }),
      isPodcastVoice('Aoede'),
      isPodcastVoice('aoede'),
      isPodcastVoice('Unknown'),
    ],
    expected: [
      DEFAULT_PODCAST_VOICES,
      { A: 'Kore', B: DEFAULT_PODCAST_VOICES.B },
      { A: 'Puck', B: 'Sulafat' },
      DEFAULT_PODCAST_VOICES,
      true,
      false,
      false,
    ],
  })
})
