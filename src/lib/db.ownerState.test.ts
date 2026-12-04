import { describe, it, expect, vi, beforeEach } from 'vitest'

// Fake neon SQL client: a tagged-template function that records every call.
interface Call {
  text: string
  values: unknown[]
}
const calls: Call[] = []
let selectRows: unknown[] = []

vi.mock('@neondatabase/serverless', () => ({
  neon: () => async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join('?')
    calls.push({ text, values })
    return /^\s*SELECT/i.test(text) ? selectRows : []
  },
}))

import { writeOwnerState, loadOwnerState } from './db'

/** The JSON blob written to a given store key, parsed back. */
function written(key: string): Record<string, unknown> {
  const call = calls.find((c) => /INSERT INTO saves/.test(c.text) && c.values[1] === key)
  if (!call) throw new Error(`no upsert for ${key}`)
  return JSON.parse(call.values[2] as string)
}

beforeEach(() => {
  process.env.DATABASE_URL = 'postgres://fake'
  calls.length = 0
  selectRows = []
})

describe('writeOwnerState', () => {
  const raw = {
    _fleetBlob: { satellites: [{ id: 'old' }], fleetNote: 'keep-me' },
    _contractsBlob: { contracts: [], targetId: 'c-42', pinned: ['x'] },
    _storyBlob: { arcs: [], dispatches: [], rival: { name: 'old' }, lastStoryAt: 123, mystery: { a: 1 } },
  }
  const next = {
    agency: { funding: 10, reputation: 2, founded: true },
    fleet: [{ id: 'sat-1' }],
    contracts: [{ id: 'c-1' }],
    story: { arcs: [{ id: 'a' }], dispatches: [{ id: 'd' }], rival: { name: 'new' } },
  }
  const digest = { atSim: 5, contractsExpired: [], rivalClaimed: ['T'], newOffers: 0, arcBeat: null, dispatches: [] }

  it('preserves unknown fields in the fleet, contracts and story blobs', async () => {
    await writeOwnerState('owner-1', next, digest, 99, raw)

    const fleet = written('hyperion-fleet-v1')
    expect(fleet.fleetNote).toBe('keep-me')
    expect(fleet.satellites).toEqual([{ id: 'sat-1' }])

    const contracts = written('hyperion-contracts-v1')
    expect(contracts.pinned).toEqual(['x'])
    expect(contracts.targetId).toBe('c-42')
    expect(contracts.contracts).toEqual([{ id: 'c-1' }])

    const story = written('hyperion-story-v1')
    expect(story.lastStoryAt).toBe(123)
    expect(story.mystery).toEqual({ a: 1 })
    expect(story.rival).toEqual({ name: 'new' })
    expect(story.arcs).toEqual([{ id: 'a' }])
  })

  it('writes the digest and worldmeta for the owner', async () => {
    await writeOwnerState('owner-1', next, digest, 99, raw)
    expect(written('hyperion-worlddigest-v1')).toEqual(digest)
    expect(written('hyperion-worldmeta-v1')).toEqual({ lastTickSim: 99 })
    expect(calls.every((c) => c.values[0] === 'owner-1')).toBe(true)
  })

  it('defaults targetId to null when the raw blob has none', async () => {
    await writeOwnerState('o', next, digest, 1, { ...raw, _contractsBlob: {} })
    expect(written('hyperion-contracts-v1').targetId).toBeNull()
  })
})

describe('loadOwnerState', () => {
  it('returns null when the agency is not founded', async () => {
    selectRows = [{ key: 'hyperion-agency-v1', data: { founded: false } }]
    expect(await loadOwnerState('o')).toBeNull()
  })

  it('exposes raw blobs with unknown fields so they can be merged back', async () => {
    selectRows = [
      { key: 'hyperion-agency-v1', data: { founded: true, funding: 7, extra: 'x' } },
      { key: 'hyperion-fleet-v1', data: { satellites: [{ id: 's' }], fleetNote: 'n' } },
      { key: 'hyperion-contracts-v1', data: { contracts: [], targetId: 't' } },
      { key: 'hyperion-story-v1', data: { arcs: [], dispatches: [], lastStoryAt: 9 } },
    ]
    const state = await loadOwnerState('o')
    expect(state).not.toBeNull()
    expect(state!.agency.funding).toBe(7)
    expect(state!.agency.reputation).toBe(0)
    expect(state!.agency.extra).toBe('x')
    expect(state!._fleetBlob.fleetNote).toBe('n')
    expect(state!._contractsBlob.targetId).toBe('t')
    expect(state!._storyBlob.lastStoryAt).toBe(9)
  })
})
