import { useState } from 'react'

export function Section({ title, children, initiallyOpen = false }: { title: string; children: React.ReactNode; initiallyOpen?: boolean }) {
  const [open, setOpen] = useState(initiallyOpen)
  return (
    <details className="group rounded-[12px] border border-separator bg-window/35" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-3 text-ui font-semibold text-label marker:hidden focus-visible:outline-2 focus-visible:outline-focus">
        {title}
        <span aria-hidden className="text-secondary transition-transform group-open:rotate-90">›</span>
      </summary>
      <div className="space-y-4 border-t border-separator px-4 py-4">{children}</div>
    </details>
  )
}
