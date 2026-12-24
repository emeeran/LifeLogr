import { describe, expect, it } from 'vitest'
import { orderNav } from './navOrder'

const views = (saved: string[]) => orderNav(saved).map((i) => i.view)

describe('orderNav', () => {
  it('uses the default order until the user drags', () => {
    expect(views([])).toEqual(['calendar', 'timeline', 'notes', 'media', 'trash'])
  })
  it('drops retired views and slots new ones in at their default position', () => {
    expect(views(['notes', 'stats', 'calendar', 'timeline'])).toEqual([
      'notes',
      'media',
      'trash',
      'calendar',
      'timeline',
    ])
  })
})
