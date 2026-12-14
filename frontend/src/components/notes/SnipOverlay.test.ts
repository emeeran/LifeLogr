import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import SnipOverlay from './SnipOverlay.vue'

/** The captured screen is shown half-size and centred, not full-bleed: the
 *  drag surface is the image frame, not the whole overlay. */
describe('SnipOverlay', () => {
  it('puts the screenshot in a centred frame that owns the drag handlers', () => {
    const w = mount(SnipOverlay, { props: { src: 'blob:x' }, attachTo: document.body })
    const frame = w.find('.snip-overlay > .snip-frame')
    expect(frame.exists()).toBe(true)
    expect(frame.find('img.snip-img').attributes('src')).toBe('blob:x')
    // No selection box until the user drags.
    expect(w.find('.snip-sel').exists()).toBe(false)
    w.unmount()
  })

  it('cancels on Esc and on the close button', async () => {
    const w = mount(SnipOverlay, { props: { src: 'blob:x' }, attachTo: document.body })
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await w.find('button.snip-x').trigger('click')
    expect(w.emitted('cancel')).toHaveLength(2)
    w.unmount()
  })
})
