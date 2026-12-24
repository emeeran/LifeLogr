import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'

// Vitest runs without injected globals, so RTL cannot register this itself.
afterEach(cleanup)
