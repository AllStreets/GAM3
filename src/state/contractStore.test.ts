import { describe, it, expect, beforeEach } from 'vitest'
import { useContractStore, type Contract } from './contractStore'
import { useAgencyStore } from './agencyStore'
import { useGameStore } from './gameStore'
import { useStoryStore } from './storyStore'
import { subPoint } from '@/lib/intercept'
import { matchBonusFunding } from '@/lib/contractMeta'
import { saveJSON } from '@/lib/persist'
import { type Objective, objectiveRewardScale } from '@/lib/contractObjective'

// Use a far-future deadline (sim-seconds) so tests do not inadvertently hit the
// stale-contract expiry guard. Individual tests that want to test expiry pass
// their own deadline override.
const FAR_FUTURE = 999_999_999
const mk = (over: Partial<Contract> = {}): Contract => ({
  id: 'c1', eventId: 'e1', title: 'Test', kind: 'quake', lat: 0, lon: 0,
  deadline: FAR_FUTURE, reward: { funding: 200, reputation: 10 }, status: 'available',
  archetype: 'relief', preferredCapability: 'imaging',
  ...over,
})

beforeEach(() => {
  useContractStore.getState().resetForTest()
  useAgencyStore.getState().resetForTest()
  useGameStore.getState().resetForTest()
  useStoryStore.getState().resetForTest()
})

describe('contractStore', () => {
  it('setAvailable adds new contracts without clobbering existing status', () => {
    useContractStore.getState().setAvailable([mk()])
    useContractStore.getState().accept('c1')
    useContractStore.getState().setAvailable([mk(), mk({ id: 'c2' })])
    const cs = useContractStore.getState().contracts
    expect(cs.find((c) => c.id === 'c1')!.status).toBe('active') // not reset to available
    expect(cs.find((c) => c.id === 'c2')!.status).toBe('available')
  })

  it('accept respects the active cap', () => {
    // reputation 0 → cap 1
    useContractStore.getState().setAvailable([mk(), mk({ id: 'c2' })])
    expect(useContractStore.getState().accept('c1')).toBe(true)
    expect(useContractStore.getState().accept('c2')).toBe(false)
  })

  it('evaluate completes a contract whose target is under a satellite, and rewards the agency', () => {
    const sat = useGameStore.getState().satellites[0]
    const sp = subPoint(sat.elements, 5000) // a point the sat is directly over at t=5000
    // sat[0] has capability 'imaging'; quake contract prefers 'imaging' → match
    useContractStore.getState().setAvailable([mk({ lat: sp.lat, lon: sp.lon })])
    useContractStore.getState().accept('c1')
    const beforeFunding = useAgencyStore.getState().funding
    const { completed } = useContractStore.getState().evaluate(useGameStore.getState().satellites, 5000)
    expect(completed).toHaveLength(1)
    expect(useContractStore.getState().contracts[0].status).toBe('completed')
    // sat[0] is imaging, preferredCapability is imaging → matched → bonus applied
    expect(useAgencyStore.getState().funding).toBe(beforeFunding + matchBonusFunding(200, true))
  })

  it('evaluate fails a contract past its deadline', () => {
    useContractStore.getState().setAvailable([mk({ lat: 90, lon: 0 })])
    useContractStore.getState().accept('c1')
    // Force a past deadline on the now-active contract so evaluate can fail it.
    useContractStore.setState((s) => ({
      contracts: s.contracts.map((c) => c.id === 'c1' ? { ...c, deadline: 10 } : c),
    }))
    const { failed } = useContractStore.getState().evaluate(useGameStore.getState().satellites, 999)
    expect(failed).toHaveLength(1)
    expect(useContractStore.getState().contracts.find((c) => c.id === 'c1')!.status).toBe('failed')
  })

  it('evaluate drops an expired available contract with no rep change', () => {
    useContractStore.getState().setAvailable([mk({ deadline: 10 })])
    const repBefore = useAgencyStore.getState().reputation
    useContractStore.getState().evaluate(useGameStore.getState().satellites, 999)
    const cs = useContractStore.getState().contracts
    expect(cs.filter((c) => c.id === 'c1')).toHaveLength(0)
    expect(useAgencyStore.getState().reputation).toBe(repBefore)
  })

  it('accept refuses an already-expired contract', () => {
    useContractStore.getState().setAvailable([mk({ deadline: 10 })])
    // simNow() will be much larger than 10 in any test environment
    const ok = useContractStore.getState().accept('c1')
    expect(ok).toBe(false)
    expect(useContractStore.getState().contracts[0].status).toBe('available')
  })

  it('setAvailable refreshes an existing available contract deadline', () => {
    useContractStore.getState().setAvailable([mk({ deadline: 100 })])
    useContractStore.getState().setAvailable([mk({ deadline: 999_999 })])
    const c = useContractStore.getState().contracts.find((x) => x.id === 'c1')!
    expect(c.deadline).toBe(999_999)
    expect(c.status).toBe('available')
  })

  it('evaluate awards match bonus funding when satellite capability matches', () => {
    const sat = useGameStore.getState().satellites[0] // imaging capability
    const sp = subPoint(sat.elements, 5000)
    useContractStore.getState().setAvailable([mk({ lat: sp.lat, lon: sp.lon, preferredCapability: 'imaging' })])
    useContractStore.getState().accept('c1')
    const before = useAgencyStore.getState().funding
    useContractStore.getState().evaluate(useGameStore.getState().satellites, 5000)
    const expected = matchBonusFunding(200, true)
    expect(useAgencyStore.getState().funding).toBe(before + expected)
    expect(expected).toBeGreaterThan(200) // sanity: bonus was actually applied
  })

  it('evaluate awards base funding when satellite capability does not match', () => {
    const sat = useGameStore.getState().satellites[0] // imaging capability
    const sp = subPoint(sat.elements, 5000)
    // Use thermal as preferred — imaging sat won't match
    useContractStore.getState().setAvailable([mk({ lat: sp.lat, lon: sp.lon, preferredCapability: 'thermal' })])
    useContractStore.getState().accept('c1')
    const before = useAgencyStore.getState().funding
    useContractStore.getState().evaluate(useGameStore.getState().satellites, 5000)
    expect(useAgencyStore.getState().funding).toBe(before + 200) // base, no bonus
  })

  it('completed items include completedBy and matched fields', () => {
    const sat = useGameStore.getState().satellites[0] // imaging
    const sp = subPoint(sat.elements, 5000)
    // matching capability
    useContractStore.getState().setAvailable([mk({ lat: sp.lat, lon: sp.lon, preferredCapability: 'imaging' })])
    useContractStore.getState().accept('c1')
    const { completed } = useContractStore.getState().evaluate(useGameStore.getState().satellites, 5000)
    expect(completed).toHaveLength(1)
    expect(completed[0].completedBy).toBe(sat.id)
    expect(completed[0].matched).toBe(true)
  })

  it('two consecutive completions raise streak to 2 and set multiplier > 1 on the second', () => {
    const sat = useGameStore.getState().satellites[0]
    const sp = subPoint(sat.elements, 5000)

    // First completion — streak becomes 1, multiplier = 1.0
    useContractStore.getState().setAvailable([mk({ lat: sp.lat, lon: sp.lon })])
    useContractStore.getState().accept('c1')
    useContractStore.getState().evaluate(useGameStore.getState().satellites, 5000)
    expect(useGameStore.getState().streak).toBe(1)
    const firstEvent = useContractStore.getState().lastCompletion
    expect(firstEvent).not.toBeNull()
    expect(firstEvent!.streak).toBe(1)
    expect(firstEvent!.multiplier).toBe(1.0)

    // Reset contracts but NOT gameStore streak (streak persists across completions).
    useContractStore.getState().resetForTest()
    useContractStore.getState().setAvailable([mk({ id: 'c2', lat: sp.lat, lon: sp.lon })])
    useContractStore.getState().accept('c2')

    const beforeFunding = useAgencyStore.getState().funding
    useContractStore.getState().evaluate(useGameStore.getState().satellites, 5000)

    // Second completion — streak should now be 2, multiplier > 1.
    expect(useGameStore.getState().streak).toBe(2)
    const secondEvent = useContractStore.getState().lastCompletion
    expect(secondEvent).not.toBeNull()
    expect(secondEvent!.streak).toBe(2)
    expect(secondEvent!.multiplier).toBeGreaterThan(1)

    // The awarded funding reflects the multiplier (single award, already applied).
    const expectedBase = matchBonusFunding(200, true) // matched, base bonus applied
    const expectedMultiplied = Math.round(expectedBase * secondEvent!.multiplier)
    expect(useAgencyStore.getState().funding - beforeFunding).toBe(expectedMultiplied)
  })

  it('a failure resets the streak', () => {
    const sat = useGameStore.getState().satellites[0]
    const sp = subPoint(sat.elements, 5000)

    // Complete one contract to build streak.
    useContractStore.getState().setAvailable([mk({ lat: sp.lat, lon: sp.lon })])
    useContractStore.getState().accept('c1')
    useContractStore.getState().evaluate(useGameStore.getState().satellites, 5000)
    expect(useGameStore.getState().streak).toBe(1)

    // Fail a different contract (unreachable target, past deadline).
    useContractStore.getState().setAvailable([mk({ id: 'c2', lat: 89, lon: 0 })])
    useContractStore.getState().accept('c2')
    useContractStore.setState((s) => ({
      contracts: s.contracts.map((c) => c.id === 'c2' ? { ...c, deadline: 10 } : c),
    }))
    useContractStore.getState().evaluate(useGameStore.getState().satellites, 999)
    expect(useGameStore.getState().streak).toBe(0)
  })

  it('hydrate backfills archetype and preferredCapability from kind', () => {
    // Simulate an old persisted contract without the new fields
    saveJSON('hyperion-contracts-v1', {
      contracts: [{
        id: 'c-old', eventId: 'e-old', title: 'Old contract', kind: 'wildfire',
        lat: 0, lon: 0, deadline: FAR_FUTURE,
        reward: { funding: 100, reputation: 5 }, status: 'available',
        // archetype and preferredCapability intentionally omitted (old format)
      }],
      targetId: null,
    })
    useContractStore.getState().hydrate()
    const c = useContractStore.getState().contracts[0]
    expect(c.archetype).toBe('relief')           // wildfire → relief
    expect(c.preferredCapability).toBe('thermal') // wildfire → thermal
  })

  it('evaluate sets reliefImpact on lastCompletion for a relief contract', () => {
    const sat = useGameStore.getState().satellites[0]
    const sp = subPoint(sat.elements, 5000)
    useContractStore.getState().setAvailable([mk({ lat: sp.lat, lon: sp.lon, kind: 'earthquake', archetype: 'relief' })])
    useContractStore.getState().accept('c1')
    useContractStore.getState().evaluate(useGameStore.getState().satellites, 5000)
    const ev = useContractStore.getState().lastCompletion
    expect(ev).not.toBeNull()
    expect(ev!.reliefImpact).toBeTruthy()
    expect(ev!.reliefImpact).toMatch(/relief|responder/i)
  })

  it('evaluate leaves reliefImpact undefined for a non-relief contract', () => {
    const sat = useGameStore.getState().satellites[0]
    const sp = subPoint(sat.elements, 5000)
    useContractStore.getState().setAvailable([mk({ lat: sp.lat, lon: sp.lon, archetype: 'research' })])
    useContractStore.getState().accept('c1')
    useContractStore.getState().evaluate(useGameStore.getState().satellites, 5000)
    const ev = useContractStore.getState().lastCompletion
    expect(ev).not.toBeNull()
    expect(ev!.reliefImpact).toBeUndefined()
  })

  it('Fix 3: trick-shot completion writes a notable-pass note containing "Trick-shot"', () => {
    const sat = useGameStore.getState().satellites[0]
    const sp = subPoint(sat.elements, 5000)
    // Simulate a trick-shot by injecting lastTrickShot into gameStore before evaluate.
    useGameStore.setState({ lastTrickShot: { count: 3 } })
    useContractStore.getState().setAvailable([mk({ lat: sp.lat, lon: sp.lon })])
    useContractStore.getState().accept('c1')
    useContractStore.getState().evaluate(useGameStore.getState().satellites, 5000)
    const satAfter = useGameStore.getState().satellites.find((s) => s.id === sat.id)!
    // The completing satellite should have a notable pass containing "Trick-shot"
    expect(satAfter.record.notablePasses.some((p) => p.includes('Trick-shot'))).toBe(true)
  })

  it('Fix 3: non-trick-shot completion does not write a Trick-shot note', () => {
    const sat = useGameStore.getState().satellites[0]
    const sp = subPoint(sat.elements, 5000)
    // Ensure no trick-shot in state
    useGameStore.setState({ lastTrickShot: null })
    useContractStore.getState().setAvailable([mk({ lat: sp.lat, lon: sp.lon })])
    useContractStore.getState().accept('c1')
    useContractStore.getState().evaluate(useGameStore.getState().satellites, 5000)
    const satAfter = useGameStore.getState().satellites.find((s) => s.id === sat.id)!
    expect(satAfter.record.notablePasses.some((p) => p.includes('Trick-shot'))).toBe(false)
  })

  it('Fix 4: lastManeuver is null after evaluate consumes it via a completion', () => {
    const sat = useGameStore.getState().satellites[0]
    const sp = subPoint(sat.elements, 5000)
    // Pre-set a lastManeuver and lastTrickShot
    useGameStore.setState({ lastManeuver: { grade: 'A', efficiency: 0.9, precision: 0.8, overall: 0.85 }, lastTrickShot: { count: 2 } })
    useContractStore.getState().setAvailable([mk({ lat: sp.lat, lon: sp.lon })])
    useContractStore.getState().accept('c1')
    useContractStore.getState().evaluate(useGameStore.getState().satellites, 5000)
    // After evaluate with a completion, both should be cleared
    expect(useGameStore.getState().lastManeuver).toBeNull()
    expect(useGameStore.getState().lastTrickShot).toBeNull()
  })

  it('Fix 4: lastManeuver is NOT cleared when no contract completes in the tick', () => {
    // Set a lastManeuver, but run evaluate with no contract in play
    useGameStore.setState({ lastManeuver: { grade: 'S', efficiency: 1, precision: 1, overall: 1 }, lastTrickShot: null })
    useContractStore.getState().evaluate(useGameStore.getState().satellites, 5000)
    // No completion → maneuver grade should still be there
    expect(useGameStore.getState().lastManeuver).not.toBeNull()
  })

  it('addContract appends as available', () => {
    const c = mk({ id: 'place-0-0-1000', status: 'available' })
    useContractStore.getState().addContract(c)
    const cs = useContractStore.getState().contracts
    expect(cs).toHaveLength(1)
    expect(cs[0].id).toBe('place-0-0-1000')
    expect(cs[0].status).toBe('available')
  })

  it('addContract dedupes by id — second call is a no-op', () => {
    const c = mk({ id: 'place-0-0-1000', status: 'available' })
    useContractStore.getState().addContract(c)
    useContractStore.getState().addContract(c)
    expect(useContractStore.getState().contracts).toHaveLength(1)
  })

  // ---------------------------------------------------------------------------
  // Objective-aware contract tests
  // ---------------------------------------------------------------------------

  it('objective contract does NOT complete on first in-range eval (multi-pass, needs 3)', () => {
    const sat = useGameStore.getState().satellites[0]
    const sp = subPoint(sat.elements, 5000)
    const gameObjective: Objective = { type: 'multi-pass', label: 'Monitor — 3 passes', params: { passes: 3 } }
    useContractStore.getState().setAvailable([mk({ lat: sp.lat, lon: sp.lon, gameObjective })])
    useContractStore.getState().accept('c1')
    // Initialise progress
    const { completed } = useContractStore.getState().evaluate(useGameStore.getState().satellites, 5000)
    // 1 pass done — not yet 3
    expect(completed).toHaveLength(0)
    const c = useContractStore.getState().contracts.find((x) => x.id === 'c1')!
    expect(c.status).toBe('active')
    expect(c.progress?.passesDone).toBe(1)
  })

  it('objective contract completes after enough passes (single-pass objective)', () => {
    const sat = useGameStore.getState().satellites[0]
    const sp = subPoint(sat.elements, 5000)
    const gameObjective: Objective = { type: 'single-pass', label: 'Capture', params: {} }
    useContractStore.getState().setAvailable([mk({ lat: sp.lat, lon: sp.lon, gameObjective })])
    useContractStore.getState().accept('c1')
    const { completed } = useContractStore.getState().evaluate(useGameStore.getState().satellites, 5000)
    expect(completed).toHaveLength(1)
    expect(useContractStore.getState().contracts.find((x) => x.id === 'c1')!.status).toBe('completed')
  })

  it('objective reward is scaled by objectiveRewardScale (single funding award)', () => {
    const sat = useGameStore.getState().satellites[0]
    const sp = subPoint(sat.elements, 5000)
    // multi-sat objective: completed in one tick with one sat → sats threshold = 1
    const gameObjective: Objective = { type: 'multi-sat', label: 'Track launch — 1 sat', params: { sats: 1 } }
    useContractStore.getState().setAvailable([mk({ lat: sp.lat, lon: sp.lon, gameObjective, preferredCapability: 'imaging' })])
    useContractStore.getState().accept('c1')
    const before = useAgencyStore.getState().funding
    const { completed } = useContractStore.getState().evaluate(useGameStore.getState().satellites, 5000)
    expect(completed).toHaveLength(1)
    // sat[0] is imaging → matched → matchBonusFunding applied; streak=1 → mult=1; objScale from multi-sat/1 sat
    const expectedBase = matchBonusFunding(200, true)
    const streak = 1
    const mult = 1 + Math.min(0.5, 0.1 * (streak - 1)) // = 1.0
    const objScale = objectiveRewardScale(gameObjective)
    const expected = Math.round(expectedBase * mult * objScale)
    expect(useAgencyStore.getState().funding - before).toBe(expected)
  })

  it('no-objective contract (back-compat) still completes on first in-range eval', () => {
    const sat = useGameStore.getState().satellites[0]
    const sp = subPoint(sat.elements, 5000)
    // No gameObjective field
    useContractStore.getState().setAvailable([mk({ lat: sp.lat, lon: sp.lon })])
    useContractStore.getState().accept('c1')
    const { completed } = useContractStore.getState().evaluate(useGameStore.getState().satellites, 5000)
    expect(completed).toHaveLength(1)
  })

  it('dwell objective accumulates progress across ticks', () => {
    const sat = useGameStore.getState().satellites[0]
    const sp = subPoint(sat.elements, 5000)
    // Use dwell: 90s — won't complete on the first tick (30s dt)
    const gameObjective: Objective = { type: 'dwell', label: 'Comms dwell 90s', params: { dwellSec: 90 } }
    useContractStore.getState().setAvailable([mk({ lat: sp.lat, lon: sp.lon, gameObjective })])
    useContractStore.getState().accept('c1')
    // Tick 1 — 30s accumulated, not done
    useContractStore.getState().evaluate(useGameStore.getState().satellites, 5000)
    const c = useContractStore.getState().contracts.find((x) => x.id === 'c1')!
    expect(c.status).toBe('active')
    expect(c.progress?.dwellAccumSec).toBeGreaterThan(0)
  })

  // ---------------------------------------------------------------------------
  // Rival race adjudication tests
  // ---------------------------------------------------------------------------

  it('player beats rival: contested contract completes normally + rival dispatch emitted', () => {
    const sat = useGameStore.getState().satellites[0]
    const sp = subPoint(sat.elements, 5000)
    // Inject a contested contract with a rival ETA far in the future (player
    // will complete well before the rival).
    const contestedContract = mk({
      lat: sp.lat,
      lon: sp.lon,
      status: 'active',
      contested: {
        rivalEtaSec: 999_000, // rival arrives much later
        acceptedAtSec: 0,     // accepted at t=0
      },
    })
    useContractStore.setState((s) => ({
      contracts: [...s.contracts, contestedContract],
    }))

    const beforeFunding = useAgencyStore.getState().funding
    const beforeRivalLosses = useStoryStore.getState().rival.losses

    const { completed } = useContractStore.getState().evaluate(useGameStore.getState().satellites, 5000)
    expect(completed).toHaveLength(1)
    expect(completed[0].status).toBe('completed')

    // Funding should have been awarded (single award site)
    expect(useAgencyStore.getState().funding).toBeGreaterThan(beforeFunding)

    // Rival should have gained a loss
    expect(useStoryStore.getState().rival.losses).toBe(beforeRivalLosses + 1)

    // A rival dispatch should have been emitted
    const rivalDispatches = useStoryStore.getState().dispatches.filter((d) => d.source === 'rival')
    expect(rivalDispatches.length).toBeGreaterThan(0)
    expect(rivalDispatches[0].text).toMatch(/beat/i)
  })

  it('rival claims contract when ETA elapses before player completes: soft-fail + rival wins++', () => {
    // Give the agency some reputation so the rep ding is measurable
    useAgencyStore.getState().addReputation(20)
    // Contract at the north pole — satellite won't be overhead
    const inaccessible = mk({
      lat: 89,
      lon: 0,
      status: 'active',
      contested: {
        rivalEtaSec: 100,  // rival arrives at elapsed=100
        acceptedAtSec: 0,  // accepted at sim t=0
      },
    })
    useContractStore.setState((s) => ({
      contracts: [...s.contracts, inaccessible],
    }))

    const repBefore = useAgencyStore.getState().reputation
    const beforeRivalWins = useStoryStore.getState().rival.wins

    // Evaluate at simTime=200 — rival ETA (100) has elapsed; player hasn't completed
    const { failed } = useContractStore.getState().evaluate(useGameStore.getState().satellites, 200)
    expect(failed).toHaveLength(1)
    expect(failed[0].status).toBe('failed')

    // Rival should have gained a win
    expect(useStoryStore.getState().rival.wins).toBe(beforeRivalWins + 1)

    // Rep ding should be small (only -1, not -5 like a normal expiry)
    const repAfter = useAgencyStore.getState().reputation
    expect(repBefore - repAfter).toBe(1)

    // A rival dispatch should have been emitted
    const rivalDispatches = useStoryStore.getState().dispatches.filter((d) => d.source === 'rival')
    expect(rivalDispatches.length).toBeGreaterThan(0)
    expect(rivalDispatches[0].text).toMatch(/reached/i)
  })

  it('non-contested contract failure still applies -5 rep penalty', () => {
    // Give the agency some reputation so the rep ding is measurable
    useAgencyStore.getState().addReputation(20)
    useContractStore.getState().setAvailable([mk({ lat: 89, lon: 0 })])
    useContractStore.getState().accept('c1')
    useContractStore.setState((s) => ({
      contracts: s.contracts.map((c) => c.id === 'c1' ? { ...c, deadline: 10 } : c),
    }))
    const repBefore = useAgencyStore.getState().reputation
    const { failed } = useContractStore.getState().evaluate(useGameStore.getState().satellites, 999)
    expect(failed).toHaveLength(1)
    expect(repBefore - useAgencyStore.getState().reputation).toBe(5)
  })
})

// ─── milestone accrual on completion ─────────────────────────────────────────

describe('contractStore — milestone accrual on completion', () => {
  beforeEach(() => {
    useContractStore.getState().resetForTest()
    useAgencyStore.getState().resetForTest()
    useGameStore.getState().resetForTest()
    useStoryStore.getState().resetForTest()
  })

  it('5th completion triggers a relief grant (milestone income is separate from contract award)', () => {
    const sat = useGameStore.getState().satellites[0]
    const sp = subPoint(sat.elements, 5000)

    // Complete 4 contracts without reaching the milestone
    for (let i = 0; i < 4; i++) {
      useContractStore.getState().resetForTest()
      useContractStore.getState().setAvailable([mk({ id: `c${i}`, lat: sp.lat, lon: sp.lon })])
      useContractStore.getState().accept(`c${i}`)
      useContractStore.getState().evaluate(useGameStore.getState().satellites, 5000)
    }
    expect(useAgencyStore.getState().milestones.completed).toBe(4)
    expect(useAgencyStore.getState().milestones.refitTokens).toBe(0)

    // Record funding before the 5th completion (which triggers the milestone)
    const fundingBefore5th = useAgencyStore.getState().funding

    // 5th completion
    useContractStore.getState().resetForTest()
    useContractStore.getState().setAvailable([mk({ id: 'c5', lat: sp.lat, lon: sp.lon })])
    useContractStore.getState().accept('c5')
    const { completed } = useContractStore.getState().evaluate(useGameStore.getState().satellites, 5000)
    expect(completed).toHaveLength(1)
    expect(useAgencyStore.getState().milestones.completed).toBe(5)

    // Milestone token was granted
    expect(useAgencyStore.getState().milestones.refitTokens).toBe(1)

    // Funding increased by MORE than the contract award alone (relief grant was added)
    const fundingAfter = useAgencyStore.getState().funding
    // Relief grant at 5th = §200 (in addition to the contract award)
    expect(fundingAfter - fundingBefore5th).toBeGreaterThan(200) // contract award + §200 grant
  })

  it('5th completion emits a relief-grant dispatch', () => {
    const sat = useGameStore.getState().satellites[0]
    const sp = subPoint(sat.elements, 5000)
    // Fast-forward to 5 completions
    for (let i = 0; i < 5; i++) {
      useContractStore.getState().resetForTest()
      useStoryStore.getState().resetForTest()
      useContractStore.getState().setAvailable([mk({ id: `c${i}`, lat: sp.lat, lon: sp.lon })])
      useContractStore.getState().accept(`c${i}`)
      useContractStore.getState().evaluate(useGameStore.getState().satellites, 5000)
    }
    // After 5th completion, there should be a relief-grant dispatch
    const dispatches = useStoryStore.getState().dispatches
    expect(dispatches.some((d) => d.text.match(/relief grant/i))).toBe(true)
    expect(dispatches.some((d) => d.text.match(/refit token/i))).toBe(true)
  })
})

// ─── stuck backstop ───────────────────────────────────────────────────────────

describe('contractStore — stuck backstop', () => {
  beforeEach(() => {
    useContractStore.getState().resetForTest()
    useAgencyStore.getState().resetForTest()
    useGameStore.getState().resetForTest()
    useStoryStore.getState().resetForTest()
  })

  it('fires emergency relief when funds=0, tokens=0, and agency is truly stuck', () => {
    // Set up an active contract that the fleet cannot reach
    useContractStore.getState().setAvailable([mk({ id: 'stuck-c', lat: 89, lon: 0 })])
    useContractStore.getState().accept('stuck-c')
    // Override deadline to be far future
    useContractStore.setState((s) => ({
      contracts: s.contracts.map((c) => c.id === 'stuck-c' ? { ...c, deadline: FAR_FUTURE } : c),
    }))

    // Drain all satellites and set funds to 0 so agency is stuck
    useGameStore.setState({
      satellites: useGameStore.getState().satellites.map((s) => ({ ...s, fuel: 0 })),
    })
    useAgencyStore.setState({ funding: 0 })

    // Ensure reliefEmergencyUsed is false (default)
    expect(useAgencyStore.getState().reliefEmergencyUsed).toBe(false)

    // Evaluate — the backstop should fire
    useContractStore.getState().evaluate(useGameStore.getState().satellites, 5000)

    // Agency should have received emergency relief
    expect(useAgencyStore.getState().funding).toBeGreaterThan(0)
    // reliefEmergencyUsed should be true (guard engaged)
    expect(useAgencyStore.getState().reliefEmergencyUsed).toBe(true)
    // A dispatch should have been emitted
    const dispatches = useStoryStore.getState().dispatches
    expect(dispatches.some((d) => d.text.match(/emergency relief/i))).toBe(true)
  })

  it('does NOT fire a second time (reliefEmergencyUsed guard prevents spam)', () => {
    useContractStore.getState().setAvailable([mk({ id: 'stuck-c', lat: 89, lon: 0 })])
    useContractStore.getState().accept('stuck-c')
    useContractStore.setState((s) => ({
      contracts: s.contracts.map((c) => c.id === 'stuck-c' ? { ...c, deadline: FAR_FUTURE } : c),
    }))
    useGameStore.setState({
      satellites: useGameStore.getState().satellites.map((s) => ({ ...s, fuel: 0 })),
    })
    useAgencyStore.setState({ funding: 0 })

    // First evaluate — fires the backstop
    useContractStore.getState().evaluate(useGameStore.getState().satellites, 5000)
    const fundingAfterFirst = useAgencyStore.getState().funding
    expect(fundingAfterFirst).toBeGreaterThan(0)

    // Drain funding back to 0 to re-create the stuck condition
    useAgencyStore.setState({ funding: 0 })

    // Second evaluate — guard should prevent another drop
    useContractStore.getState().evaluate(useGameStore.getState().satellites, 5001)
    // Funding should remain 0 (no second drop)
    expect(useAgencyStore.getState().funding).toBe(0)
  })

  it('does NOT fire when agency has funds', () => {
    useContractStore.getState().setAvailable([mk({ id: 'has-funds-c', lat: 89, lon: 0 })])
    useContractStore.getState().accept('has-funds-c')
    useContractStore.setState((s) => ({
      contracts: s.contracts.map((c) => c.id === 'has-funds-c' ? { ...c, deadline: FAR_FUTURE } : c),
    }))
    useGameStore.setState({
      satellites: useGameStore.getState().satellites.map((s) => ({ ...s, fuel: 0 })),
    })
    useAgencyStore.setState({ funding: 500 }) // has funds

    useContractStore.getState().evaluate(useGameStore.getState().satellites, 5000)
    // Funding should remain 500 (backstop did not fire)
    expect(useAgencyStore.getState().funding).toBe(500)
  })

  it('does NOT fire when there are no active contracts', () => {
    // No active contracts — agency is not "stuck" per the isAgencyStuck definition
    useAgencyStore.setState({ funding: 0 })
    useGameStore.setState({
      satellites: useGameStore.getState().satellites.map((s) => ({ ...s, fuel: 0 })),
    })
    const dispatchCountBefore = useStoryStore.getState().dispatches.length
    useContractStore.getState().evaluate(useGameStore.getState().satellites, 5000)
    expect(useStoryStore.getState().dispatches.length).toBe(dispatchCountBefore)
    expect(useAgencyStore.getState().funding).toBe(0)
  })
})

// ─── standDown ───────────────────────────────────────────────────────────────

describe('contractStore.standDown', () => {
  beforeEach(() => {
    useContractStore.getState().resetForTest()
    useAgencyStore.getState().resetForTest()
    useGameStore.getState().resetForTest()
    useStoryStore.getState().resetForTest()
  })

  it('returns false for a non-existent contract', () => {
    expect(useContractStore.getState().standDown('nope')).toBe(false)
  })

  it('returns false for an available (not active) contract', () => {
    useContractStore.getState().setAvailable([mk()])
    expect(useContractStore.getState().standDown('c1')).toBe(false)
    expect(useContractStore.getState().contracts[0].status).toBe('available')
  })

  it('sets an active contract to failed', () => {
    useContractStore.getState().setAvailable([mk()])
    useContractStore.getState().accept('c1')
    expect(useContractStore.getState().standDown('c1')).toBe(true)
    const c = useContractStore.getState().contracts.find((x) => x.id === 'c1')!
    expect(c.status).toBe('failed')
  })

  it('clears targetId when it pointed at the stood-down contract', () => {
    useContractStore.getState().setAvailable([mk()])
    useContractStore.getState().accept('c1')
    // accept sets targetId to c1
    expect(useContractStore.getState().targetId).toBe('c1')
    useContractStore.getState().standDown('c1')
    expect(useContractStore.getState().targetId).toBeNull()
  })

  it('does NOT clear targetId when it pointed at a different contract', () => {
    // Accept two contracts — one will be stood down, one remains active as target.
    // Boost reputation to allow 2 active contracts.
    useAgencyStore.getState().addReputation(60)
    useContractStore.getState().setAvailable([mk(), mk({ id: 'c2' })])
    useContractStore.getState().accept('c1')
    useContractStore.getState().accept('c2')
    useContractStore.getState().setTarget('c2') // target points at c2
    useContractStore.getState().standDown('c1') // stand down c1, not c2
    expect(useContractStore.getState().targetId).toBe('c2')
  })

  it('applies a -2 rep ding when agency is NOT stuck', () => {
    useAgencyStore.getState().addReputation(30) // give some rep
    const repBefore = useAgencyStore.getState().reputation
    useContractStore.getState().setAvailable([mk()])
    useContractStore.getState().accept('c1')
    // Agency has funds (default 500) and full satellites → not stuck
    useContractStore.getState().standDown('c1')
    expect(useAgencyStore.getState().reputation).toBe(repBefore - 2)
  })

  it('waives the rep ding when agency IS stuck (funds=0 and all sats dry)', () => {
    useAgencyStore.getState().addReputation(30)
    // Set all satellites to 0 fuel and funds to 0 so the agency is stuck.
    useGameStore.setState({
      satellites: useGameStore.getState().satellites.map((s) => ({ ...s, fuel: 0 })),
    })
    useAgencyStore.setState({ funding: 0 })
    const repBefore = useAgencyStore.getState().reputation
    useContractStore.getState().setAvailable([mk()])
    useContractStore.getState().accept('c1')
    useContractStore.getState().standDown('c1')
    // Rep should be unchanged (ding waived)
    expect(useAgencyStore.getState().reputation).toBe(repBefore)
  })

  it('emits a "Stood down from ..." dispatch to storyStore', () => {
    useContractStore.getState().setAvailable([mk()])
    useContractStore.getState().accept('c1')
    useContractStore.getState().standDown('c1')
    const dispatches = useStoryStore.getState().dispatches
    expect(dispatches.length).toBeGreaterThan(0)
    expect(dispatches[0].text).toMatch(/stood down from Test/i)
    expect(dispatches[0].source).toBe('story')
  })
})
