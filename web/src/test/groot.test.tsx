import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { Button } from '@groot/ui'

it('resolves and renders the vendored groot kit', () => {
  render(<Button>Kit</Button>)
  expect(screen.getByRole('button', { name: 'Kit' })).toBeTruthy()
})
