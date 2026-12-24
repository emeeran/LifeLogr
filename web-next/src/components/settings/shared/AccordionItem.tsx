import { useState, type ReactNode } from 'react'
import { ChevronDown, type LucideIcon } from 'lucide-react'
import { cx } from '../../../utils/cx'

export interface AccordionItemProps {
  title: string
  icon?: LucideIcon
  description?: string
  defaultOpen?: boolean
  children?: ReactNode
}

export default function AccordionItem({
  title,
  icon: Icon,
  defaultOpen = false,
  children,
}: AccordionItemProps) {
  const [isOpen, setIsOpen] = useState(defaultOpen)

  return (
    <section>
      <button
        onClick={() => setIsOpen((open) => !open)}
        className="w-full flex items-center gap-1.5 text-[11px] font-medium text-text-muted uppercase tracking-wide cursor-pointer select-none hover:text-text-secondary transition-colors rounded-sm"
        aria-expanded={isOpen}
      >
        {Icon && <Icon size={13} aria-hidden="true" />}
        <span className="text-[12px] font-semibold text-text-secondary tracking-tight">
          {title}
        </span>
        <ChevronDown
          size={13}
          className={cx(
            'ml-auto text-text-muted transition-transform duration-200',
            isOpen && 'rotate-180',
          )}
          aria-hidden="true"
        />
      </button>
      <div
        className={cx(
          'grid transition-all duration-200 ease-in-out',
          isOpen ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]',
        )}
      >
        <div className="overflow-hidden">
          <div className="pt-1.5" role={isOpen ? 'region' : undefined}>
            <div className="bg-surface rounded-md p-3 border border-border">{children}</div>
          </div>
        </div>
      </div>
    </section>
  )
}
