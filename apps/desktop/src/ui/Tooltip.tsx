/**
 * A short, delayed hint for icon controls (spec §16 microinteractions). The control keeps
 * its own accessible name; the tooltip only repeats it visually, with an optional shortcut.
 */
export function Tooltip({
  label,
  shortcut,
  side = 'bottom',
  children,
}: {
  label: string
  shortcut?: string
  side?: 'top' | 'bottom'
  children: React.ReactNode
}) {
  return (
    <span className="group/tip relative inline-flex">
      {children}
      <span
        aria-hidden
        className={`pointer-events-none absolute left-1/2 z-50 flex -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-[7px] bg-raised px-2 py-1 text-caption text-label opacity-0 float transition-opacity delay-0 duration-100 group-hover/tip:opacity-100 group-hover/tip:delay-300 group-has-[:focus-visible]/tip:opacity-100 ${
          side === 'bottom' ? 'top-full mt-1.5' : 'bottom-full mb-1.5'
        }`}
      >
        {label}
        {shortcut && <kbd className="font-sans text-tertiary">{shortcut}</kbd>}
      </span>
    </span>
  )
}
