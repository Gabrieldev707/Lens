import { Focus, LibraryBig, Settings2 } from 'lucide-react'
import { isMac, isTauri } from '../../lib/platform'
import { useSettingsStore } from '../../stores/settings'
import { useUiStore } from '../../stores/ui'
import { Tooltip } from '../../ui/Tooltip'

/**
 * Spec §5.1 top bar, kept quiet (§5.2): the mark on the left, what is being studied in the
 * middle, icon actions on the right. The whole bar drags the window in Tauri.
 */
export function TitleBar() {
  const view = useUiStore((s) => s.view)
  const title = useUiStore((s) => s.openVideo?.title ?? null)
  const showLibrary = useUiStore((s) => s.showLibrary)
  const settingsOpen = useUiStore((s) => s.settingsOpen)
  const setSettingsOpen = useUiStore((s) => s.setSettingsOpen)
  const studyMode = useSettingsStore((s) => s.settings.study.studyModeEnabled)
  const updateSettings = useSettingsStore((s) => s.update)
  // macOS overlay title bar: leave room for the traffic lights.
  const inset = isTauri && isMac ? 'pl-[88px]' : 'pl-5'

  return (
    <header data-tauri-drag-region className={`relative flex h-12 shrink-0 items-center gap-4 bg-window pr-3 ${inset}`}>
      <span data-tauri-drag-region className="flex items-center gap-2">
        <svg aria-hidden viewBox="0 0 22 22" className="size-[18px] shrink-0 drop-shadow-[0_0_7px_rgb(143_162_255/0.45)]">
          <defs>
            <radialGradient id="lens-mark"><stop stopColor="#dce3ff" /><stop offset="0.58" stopColor="#8fa2ff" /><stop offset="1" stopColor="#4c5ab5" /></radialGradient>
          </defs>
          <circle cx="11" cy="11" r="9.5" fill="none" stroke="#8fa2ff" strokeOpacity="0.35" />
          <path d="M2.8 11c2.2-3.8 5-5.7 8.2-5.7s6 1.9 8.2 5.7c-2.2 3.8-5 5.7-8.2 5.7S5 14.8 2.8 11Z" fill="none" stroke="#b4c2ff" strokeWidth="1.1" />
          <circle cx="11" cy="11" r="4.3" fill="url(#lens-mark)" />
          <circle cx="9.7" cy="9.4" r="1.1" fill="#fff" fillOpacity="0.8" />
        </svg>
        <span className="font-display text-ui font-semibold tracking-[0.14em] text-label">LENS</span>
      </span>

      <div data-tauri-drag-region className="pointer-events-none absolute inset-x-0 flex justify-center px-40">
        {view === 'study' && title ? (
          <p className="max-w-[56ch] truncate rounded-full bg-panel/70 px-3.5 py-1 text-ui text-secondary">{title}</p>
        ) : (
          <p className="text-ui text-tertiary">Biblioteca</p>
        )}
      </div>

      <nav aria-label="Aplicativo" className="ml-auto flex items-center gap-0.5">
        {view === 'study' && (
          <Tooltip label={`Modo estudo ${studyMode ? 'ligado' : 'desligado'}`}>
            <button
              type="button"
              aria-label="Modo estudo"
              aria-pressed={studyMode}
              onClick={() => void updateSettings({ study: { studyModeEnabled: !studyMode } })}
              className="flex size-8 items-center justify-center rounded-control text-secondary transition-colors duration-150 hover:bg-panel hover:text-label aria-pressed:bg-focus-dim aria-pressed:text-focus aria-pressed:drop-shadow-[0_0_6px_var(--color-focus)]"
            >
              <Focus size={17} strokeWidth={1.6} />
            </button>
          </Tooltip>
        )}
        <Tooltip label="Biblioteca">
          <TitleButton label="Biblioteca" active={view === 'library'} onClick={showLibrary}>
            <LibraryBig size={17} strokeWidth={1.6} />
          </TitleButton>
        </Tooltip>
        <Tooltip label="Ajustes" align="end">
          <TitleButton label="Ajustes" active={settingsOpen} expanded={settingsOpen} onClick={() => setSettingsOpen(true)}>
            <Settings2 size={17} strokeWidth={1.6} />
          </TitleButton>
        </Tooltip>
      </nav>
    </header>
  )
}

function TitleButton(props: { label: string; active: boolean; expanded?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={props.onClick}
      aria-label={props.label}
      aria-pressed={props.active}
      aria-expanded={props.expanded}
      className="flex size-8 items-center justify-center rounded-control text-secondary transition-colors duration-150 hover:bg-panel hover:text-label aria-pressed:text-label"
    >
      {props.children}
    </button>
  )
}
