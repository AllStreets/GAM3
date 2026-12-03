// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import type { WorldDigest } from '@/lib/worldTick'

// Server rendering reads zustand's *initial* state, so the stores are replaced
// with selector-driven fakes whose state each test controls.
const fake = vi.hoisted(() => ({
  founded: true,
  digest: null as unknown,
}))

vi.mock('@/state/agencyStore', () => ({
  useAgencyStore: (sel: (s: unknown) => unknown) => sel({ founded: fake.founded }),
}))
vi.mock('@/state/worldStore', () => ({
  useWorldStore: (sel: (s: unknown) => unknown) => sel({ events: [] }),
}))
vi.mock('@/state/contractStore', () => ({
  useContractStore: (sel: (s: unknown) => unknown) => sel({ contracts: [] }),
}))
vi.mock('@/lib/worldDigest', () => ({
  useWorldDigest: (sel: (s: unknown) => unknown) => sel({ digest: fake.digest }),
  clearDigest: vi.fn(),
}))
vi.mock('@/lib/priorSession', () => ({ getPriorLastSeen: () => null }))
vi.mock('@/lib/anonId', () => ({ getAnonId: () => null }))

import ColdOpenScreen from './ColdOpenScreen'

const digest: WorldDigest = {
  atSim: 10,
  contractsExpired: ['Old Tasking'],
  rivalClaimed: ['Coastal Survey'],
  newOffers: 3,
  arcBeat: 'The signal grows louder.',
  dispatches: [],
}

const render = () => renderToStaticMarkup(createElement(ColdOpenScreen))

beforeEach(() => {
  fake.founded = true
  fake.digest = null
})

describe('ColdOpenScreen digest section', () => {
  it('renders the WHILE YOU WERE AWAY heading with every digest line', () => {
    fake.digest = digest
    const html = render()
    expect(html).toContain('WHILE YOU WERE AWAY')
    expect(html).toContain('VANTIS claimed Coastal Survey')
    expect(html).toContain('1 tasking expired without fulfilment')
    expect(html).toContain('3 new contracts on the board')
    expect(html).toContain('The signal grows louder.')
    expect(html).toContain('ENTER OPERATIONS')
  })

  it('renders nothing when there is no digest and no recap', () => {
    expect(render()).toBe('')
  })

  it('renders nothing when the agency is not founded', () => {
    fake.founded = false
    fake.digest = digest
    expect(render()).toBe('')
  })

  it('renders nothing when the digest has no displayable lines', () => {
    fake.digest = { ...digest, contractsExpired: [], rivalClaimed: [], newOffers: 0, arcBeat: null }
    expect(render()).toBe('')
  })
})
