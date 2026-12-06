import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createMaintenanceController,
  installMaintenanceFormGuard,
  MAINTENANCE_STORAGE_KEY,
} from './maintenance-banner.js'
import type { MaintenanceController } from './maintenance-banner.js'

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
    ...init,
  })
}

function createRoot(initial: Record<string, string> = {}): HTMLElement {
  const root = document.createElement('div')
  root.setAttribute('data-maintenance-root', '')
  for (const [key, value] of Object.entries(initial)) root.dataset[key] = value
  document.body.append(root)
  return root
}

const controllers: MaintenanceController[] = []

afterEach(() => {
  for (const controller of controllers.splice(0)) controller.stop()
  document.body.innerHTML = ''
  localStorage.clear()
  vi.useRealTimers()
})

describe('createMaintenanceController', () => {
  it('renders the server state and updates the header from the API snapshot', async () => {
    const root = createRoot({ enabled: 'false', mode: 'normal', revision: '0' })
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ enabled: true, mode: 'maintenance', revision: 7, reason: '发布冻结' })
    )
    const onState = vi.fn()
    const controller = createMaintenanceController({
      endpoint: '/maintenance/state',
      root,
      intervalMs: 0,
      fetchImpl,
      onState,
    })
    controllers.push(controller)

    expect(root.dataset.enabled).toBe('false')
    await controller.refresh()

    expect(fetchImpl).toHaveBeenCalledWith(
      '/maintenance/state',
      expect.objectContaining({ cache: 'no-store' })
    )
    expect(root.dataset.enabled).toBe('true')
    expect(root.dataset.mode).toBe('maintenance')
    expect(root.dataset.revision).toBe('7')
    const banner = root.querySelector('[data-maintenance-banner]')
    expect(banner).not.toBeNull()
    expect(banner?.textContent).toContain('维护中')
    expect(banner?.querySelector('[data-maintenance-message]')?.textContent).toBe('发布冻结')
    expect(localStorage.getItem(MAINTENANCE_STORAGE_KEY)).toContain('"enabled":true')
    expect(onState).toHaveBeenLastCalledWith(
      expect.objectContaining({ enabled: true, revision: 7 })
    )

    await controller.refresh()
  })

  it('polls the endpoint on an interval', async () => {
    vi.useFakeTimers()
    const root = createRoot()
    const fetchImpl = vi.fn(async () => jsonResponse({ enabled: false }))
    const controller = createMaintenanceController({
      endpoint: '/state',
      root,
      intervalMs: 1000,
      fetchImpl,
      lockForms: false,
    })
    controllers.push(controller)
    controller.start()

    await vi.advanceTimersByTimeAsync(0)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(2500)
    expect(fetchImpl).toHaveBeenCalledTimes(3)
  })

  it('syncs instantly from storage events fired by other tabs', () => {
    const root = createRoot()
    const controller = createMaintenanceController({
      endpoint: '/state',
      root,
      intervalMs: 0,
      fetchImpl: vi.fn(),
      lockForms: false,
    })
    controllers.push(controller)
    controller.start()

    const event = new Event('storage') as StorageEvent
    Object.defineProperty(event, 'key', { value: MAINTENANCE_STORAGE_KEY })
    Object.defineProperty(event, 'newValue', {
      value: JSON.stringify({ enabled: true, mode: 'maintenance', revision: 9 }),
    })
    window.dispatchEvent(event)

    expect(root.dataset.enabled).toBe('true')
    expect(root.dataset.revision).toBe('9')
    expect(root.querySelector('[data-maintenance-banner]')).not.toBeNull()
    expect(controller.getState().enabled).toBe(true)
  })

  it('keeps the last known banner when a poll fails', async () => {
    const root = createRoot()
    const controller = createMaintenanceController({
      endpoint: '/state',
      root,
      intervalMs: 0,
      fetchImpl: vi.fn(async () => jsonResponse({ enabled: true, revision: 2, reason: '保持' })),
      lockForms: false,
    })
    controllers.push(controller)
    await controller.refresh()
    expect(root.querySelector('[data-maintenance-banner]')).not.toBeNull()

    const failing = createMaintenanceController({
      endpoint: '/state',
      root,
      intervalMs: 0,
      fetchImpl: vi.fn(async () => new Response('boom', { status: 500 })),
      lockForms: false,
    })
    controllers.push(failing)
    failing.apply({ enabled: true, mode: 'maintenance', revision: 3 })
    await failing.refresh()
    expect(failing.getState().enabled).toBe(true)
    expect(root.dataset.connection).toBe('error')
    expect(root.querySelector('[data-maintenance-banner]')).not.toBeNull()
  })
})

describe('installMaintenanceFormGuard', () => {
  it('blocks and notices non-control forms while maintenance is on', () => {
    const root = createRoot()
    const controller = createMaintenanceController({
      endpoint: '/state',
      root,
      intervalMs: 0,
      fetchImpl: vi.fn(),
    })
    controllers.push(controller)
    controller.start()
    controller.apply({ enabled: true, reason: '表单也得守住' })

    const form = document.createElement('form')
    form.setAttribute('method', 'post')
    form.setAttribute('action', '/write')
    const input = document.createElement('input')
    input.name = 'content'
    form.append(input, document.createElement('button'))
    document.body.append(form)

    const submit = new Event('submit', { cancelable: true, bubbles: true })
    form.dispatchEvent(submit)

    expect(submit.defaultPrevented).toBe(true)
    const notice = document.querySelector('[data-maintenance-form-notice]')
    expect(notice).not.toBeNull()
    expect(notice?.textContent).toBe('表单也得守住')
  })

  it('exempts the switch control form even while maintenance is on', () => {
    const doc = document
    const dispose = installMaintenanceFormGuard(doc, () => ({ enabled: true }))

    const controlForm = document.createElement('form')
    controlForm.setAttribute('data-maintenance-control', '')
    controlForm.action = '/maintenance/toggle'
    document.body.append(controlForm)

    const submit = new Event('submit', { cancelable: true, bubbles: true })
    controlForm.dispatchEvent(submit)
    expect(submit.defaultPrevented).toBe(false)
    expect(document.querySelector('[data-maintenance-form-notice]')).toBeNull()

    dispose()
  })

  it('lets forms submit normally when the mode is normal', () => {
    const dispose = installMaintenanceFormGuard(document, () => ({ enabled: false }))
    const form = document.createElement('form')
    document.body.append(form)
    const submit = new Event('submit', { cancelable: true, bubbles: true })
    form.dispatchEvent(submit)
    expect(submit.defaultPrevented).toBe(false)
    dispose()
  })
})
