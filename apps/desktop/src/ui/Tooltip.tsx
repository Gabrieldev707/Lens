/**
 * A short, delayed hint for icon controls (spec §16 microinteractions). The control keeps
 * its own accessible name; the tooltip only repeats it visually, with an optional shortcut.
 * While the control's menu or sheet is open (aria-expanded), the hint stays away.
 */
export function Tooltip({
  label,
  shortcut,
  side = 'bottom',
  align = 'center',
  children,
}: {
  label: string
  shortcut?: string
  side?: 'top' | 'bottom'
  /** "end" for controls at the window's right edge, so the hint stays inside it. */
  align?: 'center' | 'end'
  children: React.ReactNode
}) {
  return (
    <span className="group/tip relative inline-flex">
      {children}
      <span
        aria-hidden
        className={`pointer-events-none absolute z-40 flex items-center gap-2 whitespace-nowrap rounded-[7px] bg-raised px-2 py-1 text-caption text-label opacity-0 float transition-opacity delay-0 duration-100 group-hover/tip:opacity-100 group-hover/tip:delay-300 group-has-[:focus-visible]/tip:opacity-100 group-has-[[aria-expanded=true]]/tip:hidden ${
          side === 'bottom' ? 'top-full mt-1.5' : 'bottom-full mb-1.5'
        } ${align === 'end' ? 'right-0' : 'left-1/2 -translate-x-1/2'}`}
      >
        {label}
        {shortcut && <kbd className="font-sans text-tertiary">{shortcut}</kbd>}
      </span>
    </span>
  )
}
