/**
 * DedicationTab — full-bleed host for the memorial tribute.
 *
 * Renders edge-to-edge (no padding) so the tribute image fills the whole
 * panel; the settings chrome supplies the surrounding frame.
 */
import memorialImg from '../../../assets/tariq-memorial-tribute.jpg'
import MemorialTribute from '../MemorialTribute'

export default function DedicationTab() {
  return (
    <div className="dedication-tab h-full w-full">
      <MemorialTribute image={memorialImg} />
    </div>
  )
}
