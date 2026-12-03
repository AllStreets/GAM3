'use client'

import { useEffect, useRef, useState } from 'react'
import { useContractStore, type CompletionEvent } from '@/state/contractStore'
import { audio } from '@/audio/AudioEngine'
import { ARCHETYPE_COLOR } from '@/lib/archetype'
import type { PlaceImage } from '@/lib/placeImage'

// ──────────────────────────────────────────────────────────────────────────────
// Helpers
// ──────────────────────────────────────────────────────────────────────────────

const ARCHETYPE_LABEL: Record<string, string> = {
  relief: 'RELIEF',
  research: 'SCIENCE',
  defense: 'DEFENSE',
}

// Count-up hook: animates a number from 0 → target over `ms` milliseconds.
function useCountUp(target: number, ms: number, running: boolean): number {
  const [value, setValue] = useState(0)
  const raf = useRef<number>(0)
  const startRef = useRef<number | null>(null)

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset the counter when the animation stops
    if (!running) { setValue(0); return }
    startRef.current = null
    const tick = (now: number) => {
      if (startRef.current === null) startRef.current = now
      const frac = Math.min(1, (now - startRef.current) / ms)
      setValue(Math.round(frac * target))
      if (frac < 1) raf.current = requestAnimationFrame(tick)
      else setValue(target)
    }
    raf.current = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf.current)
  }, [target, ms, running])

  return value
}

// ──────────────────────────────────────────────────────────────────────────────
// Overlay
// ──────────────────────────────────────────────────────────────────────────────

interface PhaseState {
  /** 0=title, 1=downlink, 2=tally, 3=chips, 4=done */
  phase: number
  event: CompletionEvent
}

export default function CompletionCinematic() {
  const lastCompletion = useContractStore((s) => s.lastCompletion)
  const clearCompletion = useContractStore((s) => s.clearCompletion)

  const [active, setActive] = useState<PhaseState | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const clearedRef = useRef<string | null>(null)

  // City image state — progressive enhancement, never blocks sequence.
  const [placeImage, setPlaceImage] = useState<PlaceImage | null>(null)
  const [imgError, setImgError] = useState(false)
  const fetchIdRef = useRef(0)

  // Pick up a new event and fire image fetch immediately (non-blocking).
  useEffect(() => {
    if (!lastCompletion) return
    if (lastCompletion.contractId === clearedRef.current) return
    setActive({ phase: 0, event: lastCompletion })

    // Reset image state for new completion.
    setPlaceImage(null)
    setImgError(false)
    const fetchId = ++fetchIdRef.current
    const { lat, lon } = lastCompletion
    void (async () => {
      try {
        const res = await fetch(`/api/place-image?lat=${lat}&lon=${lon}`)
        if (!res.ok) return
        const data = (await res.json()) as PlaceImage
        // Race-guard: ignore if a newer completion has started.
        if (fetchIdRef.current === fetchId) {
          setPlaceImage(data)
        }
      } catch {
        // Network error — image is purely progressive, nothing to do.
      }
    })()
  }, [lastCompletion])

  // Phase advancement.
  useEffect(() => {
    if (!active) return
    if (active.phase >= 4) return // done

    const delays: number[] = [
      600,   // 0→1: title resolve → start downlink
      1600,  // 1→2: downlink complete → start tally
      1200,  // 2→3: tally done → chips + flourish
      1400,  // 3→4: auto-dismiss
    ]
    timerRef.current = setTimeout(() => {
      setActive((prev) => prev ? { ...prev, phase: prev.phase + 1 } : null)
    }, delays[active.phase] ?? 1000)

    return () => { if (timerRef.current) clearTimeout(timerRef.current) }
  }, [active?.phase]) // eslint-disable-line react-hooks/exhaustive-deps

  // Dismiss when phase reaches 4.
  useEffect(() => {
    if (!active || active.phase < 4) return
    const ev = active.event
    clearedRef.current = ev.contractId
    // eslint-disable-next-line react-hooks/set-state-in-effect -- auto-dismiss once the final phase is reached
    setActive(null)
    clearCompletion()
  }, [active?.phase]) // eslint-disable-line react-hooks/exhaustive-deps

  const dismiss = () => {
    if (!active) return
    if (timerRef.current) clearTimeout(timerRef.current)
    clearedRef.current = active.event.contractId
    setActive(null)
    clearCompletion()
    // Reset image state so the next completion re-fetches clean.
    setPlaceImage(null)
    setImgError(false)
  }

  if (!active) return null

  const { phase, event } = active

  return (
    <CompletionOverlay
      event={event}
      phase={phase}
      onDismiss={dismiss}
      placeImage={placeImage}
      imgError={imgError}
      onImgError={() => setImgError(true)}
    />
  )
}

// ──────────────────────────────────────────────────────────────────────────────
// The actual rendered overlay — extracted so it doesn't re-subscribe to store.
// ──────────────────────────────────────────────────────────────────────────────

function CompletionOverlay({
  event,
  phase,
  onDismiss,
  placeImage,
  imgError,
  onImgError,
}: {
  event: CompletionEvent
  phase: number
  onDismiss: () => void
  placeImage: PlaceImage | null
  imgError: boolean
  onImgError: () => void
}) {
  const archetypeColor = ARCHETYPE_COLOR[event.archetype] ?? '#ffffff'

  // Hero image bloom: true when image is ready AND phase has reached downlink (1+).
  const hasImage = placeImage && placeImage.source !== 'none' && !imgError
  const imageVisible = hasImage && phase >= 1

  // Downlink progress (phase 1)
  const dlProgress = useCountUp(100, 1400, phase >= 1)

  // Funding tally (phase 2)
  const fundingCount = useCountUp(event.funding, 1000, phase >= 2)

  // Play stinger at start of tally phase.
  const stingerFired = useRef(false)
  useEffect(() => {
    if (phase === 2 && !stingerFired.current) {
      stingerFired.current = true
      audio.stinger()
    }
  }, [phase])

  // Play uiTick on each funding count-up step.
  const prevFunding = useRef(0)
  useEffect(() => {
    if (fundingCount > prevFunding.current && fundingCount < event.funding) {
      if (fundingCount % 20 === 0) audio.uiTick()
    }
    prevFunding.current = fundingCount
  }, [fundingCount, event.funding])

  const multiplierPct = Math.round((event.multiplier - 1) * 100)

  return (
    /* pointer-events-none on outer shell; only the dismiss button is interactive */
    <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center">
      <div
        className="pointer-events-auto relative w-80 rounded border border-[var(--accent)] bg-black/80 p-5 font-mono backdrop-blur-sm"
        style={{ boxShadow: `0 0 24px 2px ${archetypeColor}40` }}
      >
        {/* City image hero bloom — absolutely positioned, behind content, no layout impact */}
        {hasImage && (
          <div
            className="absolute inset-0 overflow-hidden rounded"
            style={{
              opacity: imageVisible ? 1 : 0,
              transform: imageVisible ? 'scale(1)' : 'scale(1.04)',
              transition: 'opacity 700ms ease-out, transform 700ms ease-out',
              pointerEvents: 'none',
            }}
          >
            <img
              src={placeImage!.url}
              alt={placeImage!.title || event.title}
              className="h-full w-full object-cover"
              onError={onImgError}
              loading="lazy"
            />
            {/* Dark gradient overlay so text remains legible */}
            <div
              className="absolute inset-0"
              style={{
                background: `linear-gradient(to bottom, rgba(0,0,0,0.72) 0%, rgba(0,0,0,0.50) 50%, rgba(0,0,0,0.80) 100%)`,
              }}
            />
            {/* Accent-color tint at top edge for archetype identity */}
            <div
              className="absolute inset-x-0 top-0 h-0.5"
              style={{ background: archetypeColor, opacity: 0.7 }}
            />
          </div>
        )}

        {/* Title */}
        <p className="relative mb-1 text-[10px] tracking-[0.4em] text-[var(--accent)] opacity-70">CONTRACT COMPLETE</p>
        <h2
          className="relative mb-4 text-sm font-bold leading-tight tracking-widest"
          style={{ color: archetypeColor }}
        >
          {event.title.toUpperCase()}
        </h2>

        {/* Data-downlink bar (phases 1+) */}
        {phase >= 1 && (
          <div className="relative mb-3">
            <p className="mb-1 text-[9px] tracking-[0.3em] text-[var(--text)] opacity-50">
              DATA DOWNLINK
            </p>
            <div className="flex items-center gap-2">
              <div className="h-1.5 flex-1 rounded-full bg-white/10">
                <div
                  className="h-full rounded-full transition-none"
                  style={{
                    width: `${dlProgress}%`,
                    background: archetypeColor,
                    boxShadow: `0 0 6px ${archetypeColor}`,
                  }}
                />
              </div>
              <span className="text-[10px] tabular-nums" style={{ color: archetypeColor }}>
                {dlProgress}%
              </span>
            </div>
          </div>
        )}

        {/* Funding tally (phases 2+) */}
        {phase >= 2 && (
          <div className="relative mb-4">
            <p className="mb-0.5 text-[9px] tracking-[0.3em] text-[var(--text)] opacity-50">FUNDING AWARDED</p>
            <p className="text-2xl font-bold tabular-nums" style={{ color: archetypeColor }}>
              ${fundingCount.toLocaleString()}
            </p>
          </div>
        )}

        {/* Archetype chip + flourishes (phases 3+) */}
        {phase >= 3 && (
          <div className="relative flex flex-wrap gap-2">
            {/* Archetype chip */}
            <span
              className="rounded border px-2 py-0.5 text-[9px] tracking-widest"
              style={{ borderColor: archetypeColor, color: archetypeColor }}
            >
              {ARCHETYPE_LABEL[event.archetype] ?? event.archetype.toUpperCase()}
            </span>

            {/* Match chip */}
            {event.matched && (
              <span className="rounded border border-emerald-400/60 px-2 py-0.5 text-[9px] tracking-widest text-emerald-400">
                CAPABILITY MATCH
              </span>
            )}

            {/* Grade chip */}
            {event.grade && (
              <span className="rounded border border-yellow-400/60 px-2 py-0.5 text-[9px] tracking-widest text-yellow-400">
                GRADE {event.grade}
              </span>
            )}

            {/* Trick-shot flourish */}
            {event.trickShot && event.trickShot > 1 && (
              <span className="rounded border border-purple-400/70 px-2 py-0.5 text-[9px] font-bold tracking-widest text-purple-400">
                TRICK-SHOT ×{event.trickShot}
              </span>
            )}

            {/* Streak flourish (show when streak ≥ 2) */}
            {event.streak >= 2 && (
              <span className="rounded border border-amber-400/70 px-2 py-0.5 text-[9px] font-bold tracking-widest text-amber-400">
                STREAK ×{event.streak}
                {multiplierPct > 0 ? ` · +${multiplierPct}%` : ''}
              </span>
            )}

            {/* Relief impact line (T6 populates this) */}
            {event.reliefImpact && (
              <p className="mt-2 w-full text-[9px] leading-relaxed text-[#ff9955]/80">
                {event.reliefImpact}
              </p>
            )}
          </div>
        )}

        {/* Image attribution — shown small when image bloomed in */}
        {hasImage && placeImage!.attribution && phase >= 1 && (
          <p
            className="relative mt-2 truncate text-[7px] opacity-25"
            title={placeImage!.attribution}
            style={{
              opacity: imageVisible ? 0.25 : 0,
              transition: 'opacity 700ms ease-out',
            }}
          >
            {placeImage!.attribution}
          </p>
        )}

        {/* Dismiss hint */}
        <button
          onClick={onDismiss}
          className="relative mt-4 block w-full cursor-pointer text-center text-[8px] tracking-[0.5em] text-[var(--text)] opacity-30 hover:opacity-60 transition-opacity"
        >
          [ DISMISS ]
        </button>
      </div>
    </div>
  )
}
