/** Stand-in for a component a feature agent has not ported yet (PORTING.md
 *  lists them). Delete this file when nothing imports it any more. */
export default function Placeholder({ name }: { name: string }) {
  return (
    <div data-placeholder={name} className="p-6 text-sm text-text-muted">
      {name} is not ported yet
    </div>
  )
}
