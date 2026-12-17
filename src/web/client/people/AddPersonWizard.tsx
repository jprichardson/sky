import { ActionIcon, Button, Checkbox, Loader, Modal, TextInput } from '@mantine/core'
import { type DragEvent, useEffect, useRef, useState } from 'react'
import type { CardScanResult } from '#lib/people/businessCard.ts'
import {
  detectSocialNetwork,
  SOCIAL_NETWORK_LABEL,
  socialProfileUrl,
  type SocialImport,
  type SocialNetwork,
} from '#lib/social/types.ts'
import {
  blankProfile,
  organizationMatches,
  type PeopleIndex,
  type ProfileDetail,
  type ProfileFields,
} from '../../../service/handler/people/types.ts'
import type { LocationChoice } from '../../../service/handler/places/types.ts'
import { useDialogTitle } from '../lib/useDialogTitle.ts'
import { placesApi } from '../places/placesApi.ts'
import { useNarrowLayout } from '../shell/useNarrowLayout.ts'
import { CardLightbox, type LightboxImage } from './CardLightbox.tsx'
import { OrganizationUndo } from './OrganizationUndo.tsx'
import { peopleApi, peopleUpload } from './peopleApi.ts'
import { PeopleImportProgress } from './peopleImportProgress.tsx'
import { type AttachedCardPreview, ProfileFormFields } from './ProfileFormFields.tsx'
import { useOrganizationEditor } from './useOrganizationEditor.ts'

type WizardStep = 'choose' | 'social' | 'card' | 'review'
type StartSource = SocialNetwork | 'card' | 'manual' | null

interface LocalPhoto {
  file: File
  previewUrl: string
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : 'Something went wrong. Try again.')
const plain = (value: string) => value.trim().toLowerCase()
const uniqueText = (values: string[]) => {
  const seen = new Set<string>()
  const kept: string[] = []
  for (const item of values) {
    if (!item) continue
    const key = plain(item)
    if (seen.has(key)) continue
    seen.add(key)
    kept.push(item)
  }
  return kept
}

const NETWORK_META: Record<
  SocialNetwork,
  {
    label: string
    inputLabel: string
    placeholder: string
    hint: string
  }
> = {
  linkedin: {
    label: 'LinkedIn',
    inputLabel: 'LinkedIn profile URL',
    placeholder: 'https://www.linkedin.com/in/…',
    hint: 'Sky uses your selected browser and existing LinkedIn sign-in. If sign-in is needed, complete it in the browser. You’ll review the details here before saving.',
  },
  x: {
    label: 'X',
    inputLabel: 'X handle or URL',
    placeholder: '@handle or https://x.com/…',
    hint: 'Enter a handle or profile link. Sky opens it in your selected browser using your existing X sign-in and prepares an editable draft.',
  },
  instagram: {
    label: 'Instagram',
    inputLabel: 'Instagram handle or URL',
    placeholder: '@handle or https://www.instagram.com/…',
    hint: 'Enter a handle or profile link. Sky opens it in your selected browser using your existing Instagram sign-in and prepares an editable draft.',
  },
}

function NetworkIcon({ network }: { network: SocialNetwork }) {
  if (network === 'linkedin') {
    return (
      <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M19 3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14m-.5 15.5v-5.3a3.26 3.26 0 0 0-3.26-3.26c-.85 0-1.84.52-2.28 1.3v-1.11h-2.79v8.37h2.79v-4.93c0-.77.62-1.4 1.39-1.4a1.4 1.4 0 0 1 1.4 1.4v4.93h2.75M6.88 8.56a1.68 1.68 0 0 0 1.68-1.68c0-.93-.75-1.69-1.68-1.69a1.69 1.69 0 0 0-1.69 1.69c0 .93.76 1.68 1.69 1.68m1.39 9.94v-8.37H5.5v8.37h2.77Z" />
      </svg>
    )
  }
  if (network === 'x') {
    return (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
      </svg>
    )
  }
  return (
    <svg
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="2.5" y="2.5" width="19" height="19" rx="5" />
      <circle cx="12" cy="12" r="4.2" />
      <circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none" />
    </svg>
  )
}

function WizardIcon({ name }: { name: 'globe' | 'card' | 'camera' | 'upload' | 'pen' | 'back' | 'chevron' }) {
  switch (name) {
    case 'globe':
      return (
        <svg
          width="21"
          height="21"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="9" />
          <path d="M3.6 9h16.8M3.6 15h16.8M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
        </svg>
      )
    case 'card':
      return (
        <svg
          width="22"
          height="22"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="2.5" y="5" width="19" height="14" rx="2.5" />
          <circle cx="8.5" cy="11" r="2" />
          <path d="M5.5 15.5c.6-1.4 1.7-2 3-2s2.4.6 3 2M14 10h4.5M14 13.5h3.5" />
        </svg>
      )
    case 'camera':
      return (
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
          <circle cx="12" cy="13" r="4" />
        </svg>
      )
    case 'upload':
      return (
        <svg
          width="19"
          height="19"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
          <polyline points="17 8 12 3 7 8" />
          <line x1="12" y1="3" x2="12" y2="15" />
        </svg>
      )
    case 'pen':
      return (
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M12 20h9" />
          <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
        </svg>
      )
    case 'back':
      return (
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M15 18l-6-6 6-6" />
        </svg>
      )
    case 'chevron':
      return (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="m9 18 6-6-6-6" />
        </svg>
      )
  }
}

export function AddPersonWizard({
  index,
  initialImport,
  onClose,
  onSaved,
  navigate,
}: {
  index: PeopleIndex
  initialImport?: SocialImport
  onClose: () => void
  onSaved: (profile: ProfileDetail) => void
  navigate: (path: string) => void
}) {
  const narrow = useNarrowLayout()
  const [step, setStep] = useState<WizardStep>(() => {
    if (initialImport?.status === 'complete' && initialImport.draft) return 'review'
    if (initialImport) return 'social'
    return 'choose'
  })
  const [source, setSource] = useState<StartSource>(() => initialImport?.network ?? null)
  const [network, setNetwork] = useState<SocialNetwork>(() => initialImport?.network ?? 'linkedin')
  const [socialInput, setSocialInput] = useState(initialImport?.url ?? '')
  const [detectedNetwork, setDetectedNetwork] = useState<SocialNetwork | null>(null)
  const [urlError, setUrlError] = useState('')
  const [job, setJob] = useState<SocialImport | undefined>(initialImport)
  const [importStarting, setImportStarting] = useState(false)

  // Business card capture state
  const [frontPhoto, setFrontPhoto] = useState<LocalPhoto | null>(null)
  const [backPhoto, setBackPhoto] = useState<LocalPhoto | null>(null)
  const [keepCardAttached, setKeepCardAttached] = useState(true)
  const [cardDrag, setCardDrag] = useState(false)
  const [cardScanning, setCardScanning] = useState(false)
  const [attachedCards, setAttachedCards] = useState<AttachedCardPreview[]>([])
  const [lightbox, setLightbox] = useState<LightboxImage | null>(null)

  const frontCameraRef = useRef<HTMLInputElement>(null)
  const frontFileRef = useRef<HTMLInputElement>(null)
  const backCameraRef = useRef<HTMLInputElement>(null)
  const backFileRef = useRef<HTMLInputElement>(null)
  const scanAbort = useRef<AbortController | null>(null)

  // Review / form state
  const [draft, setDraft] = useState<ProfileFields>(() => blankProfile('person'))
  const [notes, setNotes] = useState('')
  const [more, setMore] = useState(false)
  const [namesake, setNamesake] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [discard, setDiscard] = useState(false)
  const [leaveFor, setLeaveFor] = useState<string | null>(null)

  const appliedJobId = useRef<string | null>(null)
  const initialSnapshot = useRef(JSON.stringify(blankProfile('person')))
  const frontPhotoRef = useRef<LocalPhoto | null>(null)
  const backPhotoRef = useRef<LocalPhoto | null>(null)
  frontPhotoRef.current = frontPhoto
  backPhotoRef.current = backPhoto

  const running = job?.status === 'running'
  const networkAvailable = index.socialNetworks?.[network] ?? (network === 'linkedin' && index.linkedInAvailable)
  const duplicates = index.people.filter((item) => plain(item.name) === plain(draft.name) && Boolean(draft.name.trim()))
  const organizations = useOrganizationEditor(draft, index.orgs, (next) => {
    setDraft((old) => ({ ...old, ...next }))
    setDiscard(false)
  })
  const dirty = initialSnapshot.current !== JSON.stringify(draft) || Boolean(notes.trim()) || attachedCards.length > 0

  const dialogHeading =
    step === 'choose'
      ? 'Add person'
      : step === 'social'
        ? `Import from ${SOCIAL_NETWORK_LABEL[network]}`
        : step === 'card'
          ? 'Scan business card'
          : source === 'manual'
            ? 'Add person'
            : 'Review details'

  useDialogTitle(`sky · ${dialogHeading}${step === 'review' && draft.name.trim() ? ' · ' + draft.name.trim() : ''}`)

  // Clean up object URLs and any active card upload on unmount
  useEffect(() => {
    return () => {
      scanAbort.current?.abort()
      if (frontPhotoRef.current) URL.revokeObjectURL(frontPhotoRef.current.previewUrl)
      if (backPhotoRef.current) URL.revokeObjectURL(backPhotoRef.current.previewUrl)
    }
  }, [])

  // Support Cmd/Ctrl+V image paste while on the business card capture step
  useEffect(() => {
    if (step !== 'card' || cardScanning) return
    const onPaste = (event: ClipboardEvent) => {
      const imageItem = Array.from(event.clipboardData?.items ?? []).find((item) => item.type.startsWith('image/'))
      const file = imageItem?.getAsFile()
      if (!file) return
      event.preventDefault()
      selectCardFile(frontPhotoRef.current ? 'back' : 'front', file)
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [step, cardScanning])

  // Poll active social import job
  useEffect(() => {
    if (!running || !job) return
    let stopped = false
    const abort = new AbortController()
    const poll = async () => {
      try {
        const next = await peopleApi<SocialImport | null>('/social', undefined, abort.signal)
        if (!stopped && next?.id === job.id) {
          setJob(next)
          setError('')
        }
      } catch (err) {
        if (!stopped) setError(errorText(err))
      }
    }
    const timer = setInterval(() => {
      void poll()
    }, 1200)
    void poll()
    return () => {
      stopped = true
      abort.abort()
      clearInterval(timer)
    }
  }, [running, job?.id])

  // Apply completed social import draft and transition to Review
  useEffect(() => {
    if (job?.status !== 'complete' || !job.draft || appliedJobId.current === job.id) return
    appliedJobId.current = job.id
    const imported = job.draft
    const matchedOrgs = imported.current.map((choice) => {
      const matches = organizationMatches(choice, index.orgs)
      return matches.length === 1 ? { ...choice, name: matches[0].name, id: matches[0].id } : choice
    })
    const networkLabel = SOCIAL_NETWORK_LABEL[imported.network]
    setDraft((old) => ({
      ...old,
      name: old.name || imported.name,
      aliases: uniqueText([...old.aliases, ...imported.aliases]),
      title: old.title || imported.title,
      location: old.location || imported.location,
      emailBusiness: uniqueText([...old.emailBusiness, ...imported.emailBusiness]),
      sites: uniqueText([...old.sites, ...imported.sites, imported.url]),
      current: old.current.length ? old.current : matchedOrgs,
    }))
    setNotes((old) => [old, imported.about, `Source: [${networkLabel}](${imported.url})`].filter(Boolean).join('\n\n'))
    setNotice(imported.warning || 'The profile is ready to review. Edit anything before saving.')
    setMore(true)
    setSource(imported.network)
    setStep('review')
    if (imported.location) {
      void placesApi<LocationChoice | null>('/locations/match', { text: imported.location })
        .then((match) => {
          if (match) setDraft((old) => (old.location === imported.location ? { ...old, location: match.ref } : old))
        })
        .catch(() => {})
    }
  }, [job, index.orgs])

  const setField = <K extends keyof ProfileFields>(key: K, value: ProfileFields[K]) => {
    setDraft((old) => ({ ...old, [key]: value }))
    setDiscard(false)
  }

  const discardStagedCards = (cards: AttachedCardPreview[]) => {
    if (!cards.length) return
    void peopleApi('/card/staged/discard', { ids: cards.map((card) => card.id) }).catch(() => {})
  }

  const selectCardFile = (side: 'front' | 'back', file: File | null | undefined) => {
    if (!file) return
    setError('')
    const previewUrl = URL.createObjectURL(file)
    if (side === 'front') {
      if (frontPhotoRef.current) URL.revokeObjectURL(frontPhotoRef.current.previewUrl)
      setFrontPhoto({ file, previewUrl })
    } else {
      if (backPhotoRef.current) URL.revokeObjectURL(backPhotoRef.current.previewUrl)
      setBackPhoto({ file, previewUrl })
    }
  }

  const removeCardSlot = (side: 'front' | 'back') => {
    if (side === 'front') {
      if (frontPhoto) URL.revokeObjectURL(frontPhoto.previewUrl)
      if (backPhoto) URL.revokeObjectURL(backPhoto.previewUrl)
      setFrontPhoto(null)
      setBackPhoto(null)
    } else {
      if (backPhoto) URL.revokeObjectURL(backPhoto.previewUrl)
      setBackPhoto(null)
    }
  }

  const handleClose = () => {
    if (busy) return
    if (organizations.picker) return organizations.setPicker(null)
    if (dirty && !discard) {
      setDiscard(true)
      return
    }
    scanAbort.current?.abort()
    discardStagedCards(attachedCards)
    onClose()
  }

  const confirmDiscard = () => {
    scanAbort.current?.abort()
    discardStagedCards(attachedCards)
    onClose()
    if (leaveFor) navigate(leaveFor)
  }

  const handleBack = () => {
    if (running || importStarting || cardScanning || busy) return
    if (organizations.picker) return organizations.setPicker(null)
    setError('')
    setUrlError('')
    setDiscard(false)
    if (step === 'social' || step === 'card') {
      setStep('choose')
      return
    }
    if (step === 'review') {
      if (source === 'card') setStep('card')
      else if (source === 'linkedin' || source === 'x' || source === 'instagram') setStep('social')
      else setStep('choose')
    }
  }

  const openSocialStep = (chosen: SocialNetwork) => {
    setNetwork(chosen)
    setSource(chosen)
    setDetectedNetwork(null)
    setError('')
    setUrlError('')
    setStep('social')
  }

  const handleSocialInputChange = (value: string) => {
    setSocialInput(value)
    setUrlError('')
    setError('')
    const detected = detectSocialNetwork(value)
    if (detected && detected !== network) {
      setNetwork(detected)
      setDetectedNetwork(detected)
    } else if (!value.trim()) {
      setDetectedNetwork(null)
    }
  }

  const startSocialImport = async () => {
    let canonical: string
    try {
      canonical = socialProfileUrl(network, socialInput)
    } catch (err) {
      setUrlError(errorText(err))
      return
    }
    setImportStarting(true)
    setError('')
    setUrlError('')
    setNotice('')
    try {
      const started = await peopleApi<SocialImport>('/social', { network, url: canonical })
      appliedJobId.current = null
      setJob(started)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setImportStarting(false)
    }
  }

  const continueWithLinkOnly = () => {
    let canonical = ''
    if (socialInput.trim()) {
      try {
        canonical = socialProfileUrl(network, socialInput)
      } catch (err) {
        setUrlError(errorText(err))
        return
      }
    }
    if (canonical) {
      setDraft((old) => ({ ...old, sites: uniqueText([...old.sites, canonical]) }))
      setNotice(`Saved the ${SOCIAL_NETWORK_LABEL[network]} link to this draft. Enter the remaining details below.`)
      setMore(true)
    }
    setError('')
    setUrlError('')
    setSource('manual')
    setStep('review')
  }

  const startCardScan = async () => {
    if (!frontPhoto) return
    scanAbort.current?.abort()
    const abort = new AbortController()
    scanAbort.current = abort
    setCardScanning(true)
    setError('')
    setNotice('')
    try {
      const body = new FormData()
      body.append('front', frontPhoto.file)
      if (backPhoto) body.append('back', backPhoto.file)
      const result = await peopleUpload<CardScanResult>('/card/scan', body, abort.signal)
      const scanned = result.draft
      const matchedOrgs = scanned.organizations.map((name) => {
        const matches = organizationMatches({ name }, index.orgs)
        return matches.length === 1 ? { name: matches[0].name, id: matches[0].id } : { name }
      })
      setDraft((old) => ({
        ...old,
        name: old.name || scanned.name,
        aliases: uniqueText([...old.aliases, ...scanned.aliases]),
        title: old.title || scanned.title,
        location: old.location || scanned.location,
        emailBusiness: uniqueText([...old.emailBusiness, ...scanned.emailBusiness]),
        emailPersonal: uniqueText([...old.emailPersonal, ...scanned.emailPersonal]),
        phoneBusiness: uniqueText([...old.phoneBusiness, ...scanned.phoneBusiness]),
        phonePersonal: uniqueText([...old.phonePersonal, ...scanned.phonePersonal]),
        sites: uniqueText([...old.sites, ...scanned.sites]),
        current: old.current.length ? old.current : matchedOrgs,
      }))
      if (scanned.notes) setNotes((old) => [old, scanned.notes].filter(Boolean).join('\n\n'))
      if (keepCardAttached) {
        discardStagedCards(attachedCards)
        setAttachedCards(result.photos)
      } else {
        discardStagedCards(result.photos)
        setAttachedCards([])
      }
      setNotice(
        scanned.warning ||
          (backPhoto
            ? 'Scanned front and back of the business card. Review and edit before saving.'
            : 'Scanned the business card. Review and edit before saving.'),
      )
      setMore(
        Boolean(
          scanned.aliases.length ||
          scanned.location ||
          scanned.sites.length ||
          scanned.emailPersonal.length ||
          scanned.phonePersonal.length,
        ),
      )
      setSource('card')
      setStep('review')
      if (scanned.location) {
        void placesApi<LocationChoice | null>('/locations/match', { text: scanned.location })
          .then((match) => {
            if (match) setDraft((old) => (old.location === scanned.location ? { ...old, location: match.ref } : old))
          })
          .catch(() => {})
      }
    } catch (err) {
      if (!abort.signal.aborted) setError(errorText(err))
    } finally {
      if (!abort.signal.aborted) setCardScanning(false)
    }
  }

  const handleSave = async () => {
    if (!canSave || busy) return
    setBusy(true)
    setError('')
    try {
      const saved = await peopleApi<ProfileDetail>('/profile', {
        ...draft,
        notes,
        allowNamesake: namesake,
        ...(attachedCards.length
          ? { cardPhotos: attachedCards.map((card) => ({ id: card.id, side: card.side })) }
          : {}),
      })
      if (job) await peopleApi('/social/dismiss', { id: job.id }).catch(() => {})
      onSaved(saved)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setCardDrag(false)
    const file = Array.from(event.dataTransfer.files).find(
      (item) => item.type.startsWith('image/') || /\.heic$|\.heif$/i.test(item.name),
    )
    if (file) selectCardFile('front', file)
  }

  const stepIndex = step === 'choose' ? 0 : step === 'review' ? 2 : 1
  const stepSubtitle =
    step === 'choose'
      ? 'Choose how to start'
      : step === 'social'
        ? 'Step 2 of 3 · Social profile'
        : step === 'card'
          ? 'Step 2 of 3 · Capture photo'
          : source === 'manual'
            ? 'Manual entry'
            : 'Step 3 of 3 · Review & save'

  const canSave =
    !running &&
    !importStarting &&
    Boolean(draft.name.trim()) &&
    (duplicates.length === 0 || namesake) &&
    !organizations.blocked

  return (
    <>
      <Modal
        opened
        onClose={handleClose}
        withCloseButton={false}
        padding={0}
        size={step === 'review' ? 700 : 600}
        centered={!narrow}
        fullScreen={narrow}
        closeOnClickOutside={false}
        closeOnEscape={!organizations.picker}
        className="sky-people-dialog"
      >
        <div className="sky-people-dialog-shell">
          <header className="sky-people-dialog-header">
            {step !== 'choose' && (
              <ActionIcon
                variant="secondary"
                size="lg"
                aria-label="Back"
                disabled={running || importStarting || cardScanning || busy}
                onClick={handleBack}
              >
                <WizardIcon name="back" />
              </ActionIcon>
            )}
            <div className="sky-people-dialog-title-wrap">
              <h2 className="sky-dialog-title sky-people-dialog-title">{dialogHeading}</h2>
              <div className="sky-people-wizard-steps" aria-label="Wizard progress">
                {[0, 1, 2].map((dot) => {
                  const state =
                    source === 'manual' && step === 'review'
                      ? dot === 2
                        ? 'active'
                        : 'done'
                      : dot < stepIndex
                        ? 'done'
                        : dot === stepIndex
                          ? 'active'
                          : 'pending'
                  return <span key={dot} className="sky-people-step-dot" data-state={state} aria-hidden="true" />
                })}
                <span>{stepSubtitle}</span>
              </div>
            </div>
            <ActionIcon variant="secondary" size="lg" aria-label="Close" disabled={busy} onClick={handleClose}>
              <span aria-hidden="true">×</span>
            </ActionIcon>
          </header>

          <div className="sky-people-dialog-body">
            {step === 'choose' && (
              <div className="sky-people-wizard-choose">
                <p className="sky-people-wizard-lead">
                  Start from a social profile or business card, or enter their details yourself.
                </p>
                <div className="sky-people-choice-list">
                  <div className="sky-people-choice-card sky-people-choice-social">
                    <div className="sky-people-choice-head">
                      <span className="sky-people-choice-icon">
                        <WizardIcon name="globe" />
                      </span>
                      <div className="sky-people-choice-copy">
                        <strong>Start from a social profile</strong>
                        <span>Pick a network — Sky reads their profile in your browser for review.</span>
                      </div>
                    </div>
                    <div className="sky-people-network-grid">
                      {(['linkedin', 'x', 'instagram'] as const).map((net) => (
                        <button
                          key={net}
                          type="button"
                          className="sky-people-network-tile"
                          onClick={() => openSocialStep(net)}
                        >
                          <NetworkIcon network={net} />
                          <span>{SOCIAL_NETWORK_LABEL[net]}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <button
                    type="button"
                    className="sky-people-choice-card sky-people-choice-btn"
                    onClick={() => {
                      setSource('card')
                      setError('')
                      setStep('card')
                    }}
                  >
                    <span className="sky-people-choice-icon">
                      <WizardIcon name={narrow ? 'camera' : 'card'} />
                    </span>
                    <div className="sky-people-choice-copy">
                      <strong>Scan a business card</strong>
                      <span>
                        {narrow
                          ? 'Take a photo of the front (and optional back) — extracts details and attaches the card.'
                          : 'Snap or upload a card photo — extracts details, phone, and keeps the card attached.'}
                      </span>
                    </div>
                    <span className="sky-people-choice-chevron">
                      <WizardIcon name="chevron" />
                    </span>
                  </button>

                  <button
                    type="button"
                    className="sky-people-choice-card sky-people-choice-btn"
                    onClick={() => {
                      setSource('manual')
                      setError('')
                      setStep('review')
                    }}
                  >
                    <span className="sky-people-choice-icon">
                      <WizardIcon name="pen" />
                    </span>
                    <div className="sky-people-choice-copy">
                      <strong>Enter details manually</strong>
                      <span>Start with a clean form and fill in what you know.</span>
                    </div>
                    <span className="sky-people-choice-chevron">
                      <WizardIcon name="chevron" />
                    </span>
                  </button>
                </div>
              </div>
            )}

            {step === 'social' && (
              <form
                id="sky-people-social-form"
                className="sky-people-social-step"
                onSubmit={(event) => {
                  event.preventDefault()
                  if (networkAvailable) void startSocialImport()
                  else continueWithLinkOnly()
                }}
              >
                <div className="sky-people-network-switcher" role="tablist" aria-label="Choose social network">
                  {(['linkedin', 'x', 'instagram'] as const).map((net) => (
                    <button
                      key={net}
                      type="button"
                      role="tab"
                      aria-selected={network === net}
                      data-active={network === net}
                      disabled={running || importStarting}
                      className="sky-people-network-tab"
                      onClick={() => {
                        setNetwork(net)
                        setDetectedNetwork(null)
                        setUrlError('')
                        setError('')
                      }}
                    >
                      <NetworkIcon network={net} />
                      <span>{SOCIAL_NETWORK_LABEL[net]}</span>
                    </button>
                  ))}
                </div>

                <div className="sky-people-social-input-wrap">
                  <TextInput
                    label={
                      <span className="sky-people-social-label">
                        {NETWORK_META[network].inputLabel}
                        {detectedNetwork && (
                          <span className="sky-people-detected-pill">
                            Detected {SOCIAL_NETWORK_LABEL[detectedNetwork]}
                          </span>
                        )}
                      </span>
                    }
                    placeholder={NETWORK_META[network].placeholder}
                    value={socialInput}
                    autoFocus
                    onChange={(event) => handleSocialInputChange(event.currentTarget.value)}
                    error={urlError}
                    disabled={running || importStarting}
                  />
                </div>

                {!running && !importStarting && (
                  <p className="sky-people-social-hint">
                    {networkAvailable
                      ? NETWORK_META[network].hint
                      : `Browser import for ${SOCIAL_NETWORK_LABEL[network]} isn’t enabled on this server. You can save the link and enter details manually.`}
                  </p>
                )}

                {(running || importStarting) && (
                  <PeopleImportProgress job={running ? job : undefined} network={network} />
                )}

                {job?.status === 'failed' && (
                  <div className="sky-people-import-alert" role="alert">
                    <p>
                      {job.error}{' '}
                      {job.error?.includes('Settings → Browser automation') && (
                        <>
                          <a href="/settings/browser-automation" target="_blank" rel="noreferrer">
                            Manage browser connection
                          </a>{' '}
                        </>
                      )}
                      You can still save the link and add this person manually.
                    </p>
                  </div>
                )}

                {error && (
                  <p role="alert" className="sky-people-error">
                    {error}
                  </p>
                )}
              </form>
            )}

            {step === 'card' && (
              <div className="sky-people-card-step">
                <input
                  ref={frontCameraRef}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  className="sky-people-sr-only"
                  onChange={(event) => {
                    selectCardFile('front', event.currentTarget.files?.[0])
                    event.currentTarget.value = ''
                  }}
                />
                <input
                  ref={frontFileRef}
                  type="file"
                  accept="image/*,.heic,.heif"
                  className="sky-people-sr-only"
                  onChange={(event) => {
                    selectCardFile('front', event.currentTarget.files?.[0])
                    event.currentTarget.value = ''
                  }}
                />
                <input
                  ref={backCameraRef}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  className="sky-people-sr-only"
                  onChange={(event) => {
                    selectCardFile('back', event.currentTarget.files?.[0])
                    event.currentTarget.value = ''
                  }}
                />
                <input
                  ref={backFileRef}
                  type="file"
                  accept="image/*,.heic,.heif"
                  className="sky-people-sr-only"
                  onChange={(event) => {
                    selectCardFile('back', event.currentTarget.files?.[0])
                    event.currentTarget.value = ''
                  }}
                />

                {!frontPhoto ? (
                  <div
                    className="sky-people-card-dropzone"
                    data-drag={cardDrag}
                    onDragOver={(event) => {
                      event.preventDefault()
                      setCardDrag(true)
                    }}
                    onDragLeave={() => setCardDrag(false)}
                    onDrop={handleDrop}
                  >
                    <span className="sky-people-card-drop-icon">
                      <WizardIcon name={narrow ? 'camera' : 'card'} />
                    </span>
                    <h3>{narrow ? 'Take a photo of the business card' : 'Add a photo of the business card'}</h3>
                    <p>
                      {narrow
                        ? 'Hold the card flat in good light. You can add the back of the card right after.'
                        : 'Drop an image here, paste from your clipboard, or choose a photo. Supports JPG, PNG, WebP, and iPhone HEIC.'}
                    </p>
                    <div className="sky-people-card-actions">
                      {narrow ? (
                        <>
                          <Button variant="primary" onClick={() => frontCameraRef.current?.click()}>
                            <WizardIcon name="camera" /> Take photo
                          </Button>
                          <Button onClick={() => frontFileRef.current?.click()}>
                            <WizardIcon name="upload" /> Choose from library
                          </Button>
                        </>
                      ) : (
                        <>
                          <Button variant="primary" onClick={() => frontFileRef.current?.click()}>
                            <WizardIcon name="upload" /> Choose photo
                          </Button>
                          <Button onClick={() => frontCameraRef.current?.click()}>
                            <WizardIcon name="camera" /> Use camera
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="sky-people-card-slots">
                      <div className="sky-people-card-slot">
                        <div className="sky-people-card-slot-head">
                          <span>Front</span>
                          <span className="sky-people-card-ready">Ready</span>
                        </div>
                        <div className="sky-people-card-preview">
                          <img src={frontPhoto.previewUrl} alt="Business card front" />
                        </div>
                        <div className="sky-people-card-slot-foot">
                          <Button
                            size="compact-sm"
                            disabled={cardScanning}
                            onClick={() => (narrow ? frontCameraRef.current : frontFileRef.current)?.click()}
                          >
                            {narrow ? 'Retake' : 'Replace'}
                          </Button>
                          <Button size="compact-sm" disabled={cardScanning} onClick={() => removeCardSlot('front')}>
                            Remove
                          </Button>
                        </div>
                      </div>

                      {backPhoto ? (
                        <div className="sky-people-card-slot">
                          <div className="sky-people-card-slot-head">
                            <span>Back</span>
                            <span className="sky-people-card-optional">Optional</span>
                          </div>
                          <div className="sky-people-card-preview">
                            <img src={backPhoto.previewUrl} alt="Business card back" />
                          </div>
                          <div className="sky-people-card-slot-foot">
                            <Button
                              size="compact-sm"
                              disabled={cardScanning}
                              onClick={() => (narrow ? backCameraRef.current : backFileRef.current)?.click()}
                            >
                              {narrow ? 'Retake' : 'Replace'}
                            </Button>
                            <Button size="compact-sm" disabled={cardScanning} onClick={() => removeCardSlot('back')}>
                              Remove
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="sky-people-card-slot-add"
                          disabled={cardScanning}
                          onClick={() => (narrow ? backCameraRef.current : backFileRef.current)?.click()}
                        >
                          <WizardIcon name={narrow ? 'camera' : 'upload'} />
                          <strong>＋ Add back of card</strong>
                          <span>Optional: QR code, office address, or handwritten notes</span>
                        </button>
                      )}
                    </div>

                    <div className="sky-people-card-attach-opt">
                      <Checkbox
                        label="Attach card photo to profile"
                        description="Saved with this person’s notebook record so you can inspect the original card later."
                        checked={keepCardAttached}
                        disabled={cardScanning}
                        onChange={(event) => setKeepCardAttached(event.currentTarget.checked)}
                      />
                    </div>
                  </>
                )}

                {cardScanning && (
                  <div className="sky-people-card-reading" role="status" aria-live="polite">
                    <Loader size={24} />
                    <div>
                      <strong>Reading business card…</strong>
                      <p>Extracting name, role, organization, email, phone, and notes.</p>
                    </div>
                  </div>
                )}

                {error && (
                  <p role="alert" className="sky-people-error">
                    {error}
                  </p>
                )}
              </div>
            )}

            {step === 'review' && (
              <form
                id="sky-people-review-form"
                className="sky-people-form"
                autoComplete="off"
                inert={busy}
                onSubmit={(event) => {
                  event.preventDefault()
                  void handleSave()
                }}
              >
                {notice && (
                  <p className="sky-people-notice" role="status">
                    {notice}
                  </p>
                )}

                <ProfileFormFields
                  type="person"
                  organizations={organizations}
                  draft={draft}
                  notes={notes}
                  more={more}
                  duplicates={duplicates}
                  namesake={namesake}
                  attachedCards={attachedCards}
                  onFieldChange={setField}
                  onNotesChange={(value) => {
                    setNotes(value)
                    setDiscard(false)
                  }}
                  onMoreToggle={() => setMore((open) => !open)}
                  onNamesakeChange={setNamesake}
                  onDuplicateClick={(href) => {
                    if (!dirty || discard) {
                      discardStagedCards(attachedCards)
                      onClose()
                      navigate(href)
                    } else {
                      setLeaveFor(href)
                      setDiscard(true)
                    }
                  }}
                  onPreviewCard={setLightbox}
                  onRemoveCards={() => {
                    discardStagedCards(attachedCards)
                    setAttachedCards([])
                  }}
                />

                {error && (
                  <p role="alert" className="sky-people-error">
                    {error}
                  </p>
                )}
              </form>
            )}
          </div>

          <footer className="sky-people-dialog-footer" data-person={step === 'review'}>
            {discard ? (
              <div className="sky-people-discard-bar">
                <span>Discard your changes?</span>
                <Button
                  onClick={() => {
                    setDiscard(false)
                    setLeaveFor(null)
                  }}
                >
                  Keep editing
                </Button>
                <Button variant="danger" onClick={confirmDiscard}>
                  Discard
                </Button>
              </div>
            ) : step === 'choose' ? (
              <>
                <span />
                <div className="sky-people-dialog-footer-actions">
                  <Button onClick={handleClose}>Cancel</Button>
                </div>
              </>
            ) : step === 'social' ? (
              <>
                <Button onClick={handleBack} disabled={running || importStarting}>
                  ‹ Back
                </Button>
                <div className="sky-people-dialog-footer-actions">
                  {running ? (
                    <Button
                      variant="danger"
                      onClick={() => {
                        void peopleApi('/social/cancel', { id: job.id }).catch((err) => setError(errorText(err)))
                      }}
                    >
                      Cancel import
                    </Button>
                  ) : (
                    <>
                      {socialInput.trim() && (
                        <Button onClick={continueWithLinkOnly} disabled={importStarting}>
                          Save link only
                        </Button>
                      )}
                      {networkAvailable && (
                        <Button
                          type="submit"
                          form="sky-people-social-form"
                          variant="primary"
                          disabled={!socialInput.trim()}
                          loading={importStarting}
                        >
                          Import profile
                        </Button>
                      )}
                    </>
                  )}
                </div>
              </>
            ) : step === 'card' ? (
              <>
                <Button onClick={handleBack} disabled={cardScanning}>
                  ‹ Back
                </Button>
                <div className="sky-people-dialog-footer-actions">
                  {cardScanning ? (
                    <Button
                      onClick={() => {
                        scanAbort.current?.abort()
                        setCardScanning(false)
                      }}
                    >
                      Cancel
                    </Button>
                  ) : (
                    <Button variant="primary" disabled={!frontPhoto} onClick={() => void startCardScan()}>
                      Read business card
                    </Button>
                  )}
                </div>
              </>
            ) : (
              <>
                {organizations.undo ? (
                  <OrganizationUndo onClick={organizations.undo} disabled={busy} />
                ) : (
                  <Button onClick={handleBack} disabled={busy}>
                    ‹ Back
                  </Button>
                )}
                <div className="sky-people-dialog-footer-actions">
                  <Button onClick={handleClose} disabled={busy}>
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    form="sky-people-review-form"
                    variant="primary"
                    loading={busy}
                    disabled={!canSave}
                  >
                    Add person
                  </Button>
                </div>
              </>
            )}
          </footer>
        </div>
      </Modal>
      <CardLightbox image={lightbox} onClose={() => setLightbox(null)} />
    </>
  )
}
