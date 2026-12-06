import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MaintenanceStore, parseLegacyBoolean } from './store.js'

const tempDirs: string[] = []

function makeDataDir(prefix = 'honox-mode-store-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('MaintenanceStore persistence', () => {
  it('defaults to normal and tracks transitions with revision and audit log', () => {
    const store = new MaintenanceStore({ dataDir: makeDataDir() })
    expect(store.getState()).toMatchObject({ mode: 'normal', enabled: false, revision: 0 })

    const on = store.enable({ reason: 'release freeze', actor: 'ops-1' })
    expect(on).toMatchObject({
      mode: 'maintenance',
      enabled: true,
      revision: 1,
      reason: 'release freeze',
    })
    expect(on.updatedAt).toEqual(expect.any(String))

    const off = store.disable({ actor: 'ops-1' })
    expect(off).toMatchObject({ mode: 'normal', enabled: false, revision: 2 })

    const log = store.readLog()
    expect(log).toHaveLength(2)
    expect(log[0]).toMatchObject({ kind: 'switch', from: 'normal', to: 'maintenance', revision: 1 })
    expect(log[1]).toMatchObject({ kind: 'switch', from: 'maintenance', to: 'normal', revision: 2 })
    expect(log[0].source).toBe(store.instanceId)
  })

  it('is idempotent when switching to the current mode', () => {
    const store = new MaintenanceStore({ dataDir: makeDataDir() })
    store.enable()
    const again = store.enable()
    expect(again.revision).toBe(1)
    expect(store.readLog().filter((entry) => entry.kind === 'switch')).toHaveLength(1)
  })

  it('survives a restart: a brand new store reads the persisted switch', () => {
    const dataDir = makeDataDir()
    const first = new MaintenanceStore({ dataDir, instanceId: 'instance-a' })
    first.enable({ reason: 'before release' })

    const stateFile = join(dataDir, 'maintenance-state.json')
    const onDisk = JSON.parse(readFileSync(stateFile, 'utf8'))
    expect(onDisk.formatVersion).toBe(1)
    expect(onDisk.mode).toBe('maintenance')

    // Simulate process restart / a second instance booting from the same disk.
    const restarted = new MaintenanceStore({ dataDir, instanceId: 'instance-b' })
    const state = restarted.getState()
    expect(state.enabled).toBe(true)
    expect(state.mode).toBe('maintenance')
    expect(state.revision).toBe(1)
    expect(state.reason).toBe('before release')

    restarted.disable()
    const afterRestartDisable = new MaintenanceStore({ dataDir })
    expect(afterRestartDisable.getState().enabled).toBe(false)
    expect(afterRestartDisable.getState().revision).toBe(2)
  })

  it('converges across two live instances sharing one state directory', () => {
    const dataDir = makeDataDir()
    const instanceA = new MaintenanceStore({ dataDir, instanceId: 'A' })
    const instanceB = new MaintenanceStore({ dataDir, instanceId: 'B' })

    expect(instanceA.getState().enabled).toBe(false)
    expect(instanceB.getState().enabled).toBe(false)

    instanceA.enable({ reason: 'all instances must close writes' })
    // B has an in-memory cached state but re-checks the file signature.
    expect(instanceB.getState().enabled).toBe(true)
    expect(instanceB.getState().revision).toBe(1)

    instanceB.disable({ actor: 'B' })
    expect(instanceA.getState().enabled).toBe(false)
    expect(instanceA.getState().revision).toBe(2)
  })

  it('notifies in-process subscribers', () => {
    const store = new MaintenanceStore({ dataDir: makeDataDir() })
    const states: string[] = []
    const unsubscribe = store.subscribe((state) => states.push(state.mode))
    store.enable()
    store.disable()
    unsubscribe()
    store.enable()
    expect(states).toEqual(['maintenance', 'normal'])
  })
})

describe('legacy boolean migration', () => {
  it.each([
    ['true', true],
    ['TRUE', true],
    ['1', true],
    ['on', true],
    ['yes', true],
    ['', true],
    ['false', false],
    ['0', false],
    ['off', false],
    ['no', false],
    ['  true\n', true],
    ['enabled=true', true],
  ])('parses legacy boolean content %j -> %s', (content, expected) => {
    expect(parseLegacyBoolean(content)).toBe(expected)
  })

  it('migrates a legacy true marker into the JSON format and keeps it readable', () => {
    const dataDir = makeDataDir()
    writeFileSync(join(dataDir, 'maintenance.flag'), 'true\n', 'utf8')

    const store = new MaintenanceStore({ dataDir, instanceId: 'old-upgrade' })
    const state = store.getState()
    expect(state.mode).toBe('maintenance')
    expect(state.enabled).toBe(true)
    expect(state.revision).toBe(1)

    const migrated = JSON.parse(readFileSync(join(dataDir, 'maintenance-state.json'), 'utf8'))
    expect(migrated.formatVersion).toBe(1)
    expect(migrated.mode).toBe('maintenance')

    const migrateLog = store.readLog().find((entry) => entry.kind === 'migrate')
    expect(migrateLog).toBeDefined()
    expect(migrateLog?.to).toBe('maintenance')

    // A later boot reads the new JSON directly without re-migrating.
    const rebooted = new MaintenanceStore({ dataDir })
    expect(rebooted.getState().enabled).toBe(true)
    expect(rebooted.readLog().filter((entry) => entry.kind === 'migrate')).toHaveLength(1)
  })

  it('migrates a legacy false marker to normal', () => {
    const dataDir = makeDataDir()
    writeFileSync(join(dataDir, 'maintenance.flag'), 'false', 'utf8')
    const store = new MaintenanceStore({ dataDir })
    expect(store.getState().mode).toBe('normal')
    const onDisk = JSON.parse(readFileSync(join(dataDir, 'maintenance-state.json'), 'utf8'))
    expect(onDisk.enabled).toBe(false)
  })
})

describe('corrupt and half-written state', () => {
  it('quarantines a truncated state file and falls back without throwing', () => {
    const dataDir = makeDataDir()
    const stateFile = join(dataDir, 'maintenance-state.json')
    writeFileSync(stateFile, '{"formatVersion":1,"mode":"maintenance","revision:', 'utf8')

    const store = new MaintenanceStore({ dataDir })
    expect(() => store.getState()).not.toThrow()
    const state = store.getState()
    expect(state.enabled).toBe(false)
    expect(state.mode).toBe('normal')

    const quarantined = readdirSync(dataDir).filter((name) =>
      name.startsWith('maintenance-state.json.corrupt-')
    )
    expect(quarantined).toHaveLength(1)

    const corruptLog = store.readLog().find((entry) => entry.kind === 'corrupt')
    expect(corruptLog).toBeDefined()
    expect(corruptLog?.detail).toContain('half-written')

    // The site stays operable: a new switch change is persisted cleanly.
    store.enable({ reason: 'recovered' })
    const recovered = new MaintenanceStore({ dataDir })
    expect(recovered.getState().enabled).toBe(true)
    expect(JSON.parse(readFileSync(stateFile, 'utf8')).mode).toBe('maintenance')
  })

  it('supports fail-closed fallback for corrupt state', () => {
    const dataDir = makeDataDir()
    writeFileSync(join(dataDir, 'maintenance-state.json'), 'not-json-at-all', 'utf8')
    const store = new MaintenanceStore({ dataDir, fallbackMode: 'maintenance' })
    expect(store.getState().enabled).toBe(true)
  })

  it('never produces a half-written file from atomic writes', () => {
    const dataDir = makeDataDir()
    const store = new MaintenanceStore({ dataDir })
    for (let i = 0; i < 25; i += 1) {
      if (i % 2 === 0) store.enable()
      else store.disable()
      const files = readdirSync(dataDir)
      expect(files.some((name) => name.endsWith('.tmp') || name.includes('.tmp-'))).toBe(false)
      JSON.parse(readFileSync(join(dataDir, 'maintenance-state.json'), 'utf8'))
    }
  })
})
