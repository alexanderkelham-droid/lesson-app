import { useState, useRef, useEffect, useId } from 'react'
import { MoreHorizontal } from 'lucide-react'

// A small "More" menu for secondary actions, so each screen can keep one or
// two obvious buttons. items: [{ label, icon?: Icon, onClick, danger?, hidden?, disabled? }]
export default function MoreMenu({ items, label = 'More', icon: ButtonIcon = MoreHorizontal, className = '', align = 'right', size = 'sm' }) {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)
  const menuId = useId()
  const visible = items.filter(i => i && !i.hidden)

  useEffect(() => {
    if (!open) return
    const onDoc = e => { if (!ref.current?.contains(e.target)) setOpen(false) }
    const onKey = e => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false) } }
    document.addEventListener('mousedown', onDoc)
    document.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey, true) }
  }, [open])

  if (!visible.length) return null

  return (
    <div ref={ref} className={`relative inline-block ${className}`}>
      <button
        type="button"
        className={`btn-secondary ${size === 'sm' ? 'btn-sm' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={e => { e.stopPropagation(); setOpen(o => !o) }}
      >
        <ButtonIcon className={size === 'sm' ? 'icon-sm' : 'icon'} aria-hidden />
        <span>{label}</span>
      </button>
      {open && (
        <div
          id={menuId}
          role="menu"
          className={`absolute z-40 mt-1 min-w-[12rem] bg-white border border-gray-200 rounded-lg shadow-pop py-1 ${align === 'right' ? 'right-0' : 'left-0'}`}
          onClick={e => e.stopPropagation()}
        >
          {visible.map((item, i) => {
            const Icon = item.icon
            return (
              <button
                key={i}
                type="button"
                role="menuitem"
                disabled={item.disabled}
                onClick={() => { setOpen(false); item.onClick?.() }}
                className={`w-full text-left flex items-center gap-2 px-3 py-2 text-sm hover:bg-gray-50 disabled:opacity-50 ${item.danger ? 'text-red-700' : 'text-gray-700'}`}
              >
                {Icon && <Icon className="icon-sm flex-shrink-0" aria-hidden />}
                {item.label}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
