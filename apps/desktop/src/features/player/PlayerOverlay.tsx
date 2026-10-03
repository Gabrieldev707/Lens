import { formatTimestamp } from '@lens/domain'
import { Captions, Gauge, Maximize, Minimize, Pause, Play, Volume1, Volume2, VolumeX } from 'lucide-react'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useEscape } from '../../lib/escape-stack'
import { player, usePlayerStore } from '../../stores/player'
import { Tooltip } from '../../ui/Tooltip'
import { playerClock, usePositionSeconds } from './clock'

const RATES = [0.75, 1, 1.25, 1.5, 1.75, 2]
/** Height kept under the picture for the controls (VideoStage sizes the picture around it). */
export const PLAYER_BAR = '2.75rem'

function toggleFullscreen(stage: HTMLElement | null) {
  if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined)
  else void stage?.requestFullscreen?.().catch(() => undefined)
}

/** Over the picture, nothing but the picture: click plays/pauses, double click is full screen. */
export function PictureOverlay({ stageRef }: { stageRef: React.RefObject<HTMLElement | null> }) {
  const status = usePlayerStore((s) => s.status)
  const ready = status !== 'idle' && status !== 'loading' && status !== 'error'
  if (!ready) return null
  return (
    <div className="absolute inset-0">
      <button
        type="button"
        tabIndex={-1}
        aria-hidden
        className="absolute inset-0 cursor-default"
        onClick={() => player()?.togglePlay()}
        onDoubleClick={() => toggleFullscreen(stageRef.current)}
      />
      {status === 'paused' && (
        <span aria-hidden className="pointer-events-none absolute left-1/2 top-1/2 flex size-14 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-black/45 text-white backdrop-blur-md">
          <Play size={22} fill="currentColor" strokeWidth={0} className="translate-x-px" />
        </span>
      )}
    </div>
  )
}

/**
 * The player's controls, in the black band under the picture (spec §5.2 "video visually
 * dominant"): they never cover the video or YouTube's own buttons on it, and stay put. The
 * study timeline below the stage is the progress bar; in full screen, where it is not
 * visible, a thin progress line joins the controls.
 */
export function PlayerBar({ stageRef }: { stageRef: React.RefObject<HTMLElement | null> }) {
  const status = usePlayerStore((s) => s.status)
  const playing = status === 'playing' || status === 'buffering'
  const ready = status !== 'idle' && status !== 'loading' && status !== 'error'
  const [menu, setMenu] = useState(false)
  const fullscreen = useFullscreen()
  if (!ready) return <div aria-hidden style={{ height: PLAYER_BAR }} />
  return (
    <div className="flex items-center gap-0.5 px-1 text-white" style={{ height: PLAYER_BAR }}>
      <Control label={playing ? 'Pausar' : 'Reproduzir'} shortcut="Espaço" onClick={() => player()?.togglePlay()}>
        {playing ? <Pause size={17} fill="currentColor" strokeWidth={0} /> : <Play size={17} fill="currentColor" strokeWidth={0} />}
      </Control>
      <VolumeControl />
      <Time />
      {fullscreen ? (
        <div className="mx-3 flex-1">
          <ProgressLine />
        </div>
      ) : (
        <span className="flex-1" />
      )}
      <CaptionsControl />
      <SpeedControl open={menu} setOpen={setMenu} />
      <Control label={fullscreen ? 'Sair da tela cheia' : 'Tela cheia'} onClick={() => toggleFullscreen(stageRef.current)}>
        {fullscreen ? <Minimize size={16} strokeWidth={1.8} /> : <Maximize size={16} strokeWidth={1.8} />}
      </Control>
    </div>
  )
}

function Control(props: { label: string; shortcut?: string; pressed?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <Tooltip label={props.label} shortcut={props.shortcut} side="top">
      <button
        type="button"
        aria-label={props.label}
        aria-pressed={props.pressed}
        onClick={props.onClick}
        className="relative flex size-8 items-center justify-center rounded-[7px] text-white/85 transition-colors duration-150 hover:bg-white/12 hover:text-white aria-pressed:text-white"
      >
        {props.children}
      </button>
    </Tooltip>
  )
}

/** Thin progress line; thickens on hover. Seeking works by click or drag. */
function ProgressLine() {
  const durationMs = usePlayerStore((s) => s.durationMs)
  const trackRef = useRef<HTMLDivElement>(null)
  const fillRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const paint = (ms: number) => {
      if (fillRef.current) fillRef.current.style.transform = `scaleX(${durationMs > 0 ? Math.min(1, ms / durationMs) : 0})`
    }
    paint(playerClock.get())
    return playerClock.subscribe(paint)
  }, [durationMs])

  const seek = (event: React.PointerEvent) => {
    const rect = trackRef.current?.getBoundingClientRect()
    if (!rect || durationMs <= 0) return
    player()?.seekTo(Math.round(Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)) * durationMs))
  }

  return (
    <div
      ref={trackRef}
      aria-hidden
      className="group/progress relative flex h-3 cursor-pointer items-center"
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId)
        seek(event)
      }}
      onPointerMove={(event) => event.buttons === 1 && seek(event)}
    >
      <div className="relative h-[3px] w-full overflow-hidden rounded-full bg-white/25 transition-[height] duration-150 group-hover/progress:h-[5px]">
        <div ref={fillRef} className="absolute inset-0 origin-left scale-x-0 rounded-full bg-white" />
      </div>
    </div>
  )
}

function Time() {
  const seconds = usePositionSeconds()
  const durationMs = usePlayerStore((s) => s.durationMs)
  return (
    <span className="tabular ml-1.5 text-caption text-white/85">
      {formatTimestamp(seconds * 1000)}
      <span className="text-white/50"> / {durationMs > 0 ? formatTimestamp(durationMs) : '–:––'}</span>
    </span>
  )
}

function VolumeControl() {
  const [volume, setVolume] = useState(() => player()?.getVolume() ?? 100)
  const [muted, setMuted] = useState(() => player()?.isMuted() ?? false)
  const level = muted ? 0 : volume
  const Icon = level === 0 ? VolumeX : level < 50 ? Volume1 : Volume2
  return (
    <div className="group/volume flex items-center">
      <Control
        label={muted ? 'Ativar som' : 'Silenciar'}
        onClick={() => {
          player()?.setMuted(!muted)
          setMuted(!muted)
        }}
      >
        <Icon size={17} strokeWidth={1.8} />
      </Control>
      <input
        type="range"
        min={0}
        max={100}
        value={level}
        aria-label="Volume"
        onChange={(event) => {
          const value = Number(event.target.value)
          player()?.setVolume(value)
          setVolume(value)
          setMuted(value === 0)
        }}
        className="h-1 w-0 cursor-pointer accent-white opacity-0 transition-all duration-200 group-focus-within/volume:w-16 group-focus-within/volume:opacity-100 group-hover/volume:w-16 group-hover/volume:opacity-100"
      />
    </div>
  )
}

function CaptionsControl() {
  const [on, setOn] = useState(false)
  return (
    <Control
      label={on ? 'Ocultar legendas' : 'Legendas'}
      pressed={on}
      onClick={() => {
        player()?.setCaptions(!on)
        setOn(!on)
      }}
    >
      <Captions size={17} strokeWidth={1.8} />
      {on && <span aria-hidden className="absolute bottom-1 h-0.5 w-3 rounded-full bg-white" />}
    </Control>
  )
}

function SpeedControl({ open, setOpen }: { open: boolean; setOpen: (open: boolean) => void }) {
  const rate = usePlayerStore((s) => s.playbackRate)
  return (
    <div className="relative">
      <Control label={`Velocidade (${rate}×)`} pressed={open} onClick={() => setOpen(!open)}>
        <Gauge size={17} strokeWidth={1.8} />
      </Control>
      {open && <SpeedMenu rate={rate} onClose={() => setOpen(false)} />}
    </div>
  )
}

function SpeedMenu({ rate, onClose }: { rate: number; onClose: () => void }) {
  useEscape(onClose)
  return (
    <div role="menu" aria-label="Velocidade" className="glass absolute bottom-full right-0 mb-2 w-32 rounded-[10px] p-1 float">
      {RATES.map((value) => (
        <button
          key={value}
          type="button"
          role="menuitemradio"
          aria-checked={value === rate}
          onClick={() => {
            player()?.setPlaybackRate(value)
            onClose()
          }}
          className="tabular flex w-full items-center justify-between rounded-[7px] px-2.5 py-1.5 text-ui text-label transition-colors hover:bg-hover aria-checked:text-focus"
        >
          {value === 1 ? 'Normal' : `${value}×`}
          {value === rate && <span aria-hidden>•</span>}
        </button>
      ))}
    </div>
  )
}

function useFullscreen(): boolean {
  return useSyncExternalStore(
    (listener) => {
      document.addEventListener('fullscreenchange', listener)
      return () => document.removeEventListener('fullscreenchange', listener)
    },
    () => document.fullscreenElement !== null,
  )
}
