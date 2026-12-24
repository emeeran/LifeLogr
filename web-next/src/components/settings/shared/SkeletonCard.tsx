import { cx } from '../../../utils/cx'

export interface SkeletonCardProps {
  lines?: number
}

export default function SkeletonCard({ lines = 3 }: SkeletonCardProps) {
  return (
    <div className="space-y-2">
      {Array.from({ length: lines }, (_, i) => (
        <div
          key={i}
          className={cx(
            'h-3 rounded-md bg-border/50 animate-pulse',
            i === lines - 1 ? 'w-3/5' : 'w-full',
          )}
        />
      ))}
    </div>
  )
}
