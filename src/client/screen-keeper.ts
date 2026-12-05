/**
 * Screen transition keeper.
 *
 * The hard rule: the previous screen is never torn down before the next
 * screen is ready. A pending next screen is appended while the current one
 * stays mounted and interactive; only after `ready` resolves does the keeper
 * reveal the new screen and dispose/remove the old one. Pressing exit mid
 * transition cancels the transition generation: the pending screen is
 * discarded and the previous screen remains the settled one, so a late
 * ready callback can never swap or tear anything down.
 */

export class ScreenCancelledError extends Error {
  constructor(message = 'Screen transition was cancelled') {
    super(message)
    this.name = 'ScreenCancelledError'
  }
}

export class ScreenTimeoutError extends Error {
  readonly timeoutMs: number
  constructor(timeoutMs: number) {
    super(`Screen did not become ready within ${timeoutMs}ms`)
    this.name = 'ScreenTimeoutError'
    this.timeoutMs = timeoutMs
  }
}

export interface Screen {
  /** Stable identity of the screen. */
  id: string
  /** Root element of the screen. It is appended to the keeper container. */
  element: HTMLElement
  /** Resolves once the screen is mounted/stable and safe to reveal. */
  ready?: Promise<unknown>
  /** Optional teardown of listeners/timers; called after the swap. */
  dispose?: () => void | Promise<void>
}

export type ScreenSwapReason = 'swapped' | 'cancelled' | 'timeout' | 'ready-failed'

export interface ScreenSwapResult {
  swapped: boolean
  reason: ScreenSwapReason
  from: string | null
  to: string
  error?: unknown
}

export interface ScreenKeeperOptions {
  /** Container that hosts the screen roots. */
  container: HTMLElement
  /** Attribute used to hide a not-yet-ready screen. */
  hiddenAttribute?: string
  /** Attribute set on the active screen. */
  activeAttribute?: string
  /** Max wait for `Screen.ready`; `0`/undefined disables the timeout. */
  prepareTimeoutMs?: number
  onSwap?: (info: { from: string | null; to: string }) => void
  onCancel?: (info: { id: string }) => void
}

interface ActiveTransition {
  id: number
  screenId: string
  controller: AbortController
}

export class ScreenKeeper {
  private readonly container: HTMLElement
  private readonly hiddenAttribute: string
  private readonly activeAttribute: string
  private readonly prepareTimeoutMs: number
  private readonly onSwap?: ScreenKeeperOptions['onSwap']
  private readonly onCancel?: ScreenKeeperOptions['onCancel']

  private currentScreen: Screen | null = null
  private transitionSeq = 0
  private activeTransition: ActiveTransition | null = null
  private chain: Promise<ScreenSwapResult> = Promise.resolve({
    swapped: false,
    reason: 'cancelled',
    from: null,
    to: '',
  })
  private destroyed = false

  constructor(options: ScreenKeeperOptions) {
    this.container = options.container
    this.hiddenAttribute = options.hiddenAttribute ?? 'hidden'
    this.activeAttribute = options.activeAttribute ?? 'data-screen-active'
    this.prepareTimeoutMs = options.prepareTimeoutMs ?? 0
    this.onSwap = options.onSwap
    this.onCancel = options.onCancel
  }

  /** The currently committed (stable) screen. */
  get current(): Screen | null {
    return this.currentScreen
  }

  /** Whether a transition is still waiting for the next screen to be ready. */
  get pending(): boolean {
    return this.activeTransition !== null
  }

  /**
   * Transition to `next`. Calls are serialized in arrival order. The previous
   * screen stays mounted until `next.ready` settles successfully.
   */
  show(next: Screen, signal?: AbortSignal): Promise<ScreenSwapResult> {
    const run = this.chain.then(() => this.runShow(next, signal))
    // Keep the chain alive even if a transition result rejects unexpectedly.
    this.chain = run.then(
      (result) => result,
      () => ({
        swapped: false,
        reason: 'ready-failed' as const,
        from: this.currentScreen?.id ?? null,
        to: next.id,
      })
    )
    return run
  }

  /**
   * Press exit/back mid-transition: cancel the pending next screen. The
   * committed previous screen is left exactly as it was.
   */
  exit(reason?: unknown): void {
    const transition = this.activeTransition
    if (!transition) {
      return
    }
    if (!transition.controller.signal.aborted) {
      transition.controller.abort(reason ?? new ScreenCancelledError())
    }
    this.onCancel?.({ id: transition.screenId })
  }

  /** Tear down the current screen and stop accepting transitions. */
  async destroy(): Promise<void> {
    if (this.destroyed) {
      return
    }
    this.destroyed = true
    this.exit()
    if (this.currentScreen) {
      await this.teardownScreen(this.currentScreen)
      this.currentScreen = null
    }
  }

  private async runShow(next: Screen, externalSignal?: AbortSignal): Promise<ScreenSwapResult> {
    if (this.destroyed) {
      return {
        swapped: false,
        reason: 'cancelled',
        from: this.currentScreen?.id ?? null,
        to: next.id,
      }
    }

    const from = this.currentScreen
    const transitionId = ++this.transitionSeq
    const controller = new AbortController()
    const transition: ActiveTransition = { id: transitionId, screenId: next.id, controller }
    this.activeTransition = transition

    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort(externalSignal.reason ?? new ScreenCancelledError())
      } else {
        externalSignal.addEventListener(
          'abort',
          () => controller.abort(externalSignal.reason ?? new ScreenCancelledError()),
          { once: true }
        )
      }
    }

    // Append the next screen hidden so its islands can mount/warm up while
    // the previous screen remains fully present and interactive.
    next.element.setAttribute('data-screen-id', next.id)
    next.element.setAttribute(this.hiddenAttribute, '')
    if (!next.element.isConnected) {
      this.container.appendChild(next.element)
    }

    let timeoutTimer: ReturnType<typeof setTimeout> | null = null
    if (this.prepareTimeoutMs > 0) {
      timeoutTimer = setTimeout(() => {
        if (!controller.signal.aborted) {
          controller.abort(new ScreenTimeoutError(this.prepareTimeoutMs))
        }
      }, this.prepareTimeoutMs)
    }

    const abortPromise = new Promise<never>((_, reject) => {
      if (controller.signal.aborted) {
        reject(controller.signal.reason ?? new ScreenCancelledError())
        return
      }
      controller.signal.addEventListener(
        'abort',
        () => reject(controller.signal.reason ?? new ScreenCancelledError()),
        { once: true }
      )
    })

    let result: ScreenSwapResult
    try {
      const ready = next.ready
        ? Promise.resolve(next.ready).then(() => undefined)
        : Promise.resolve()
      await Promise.race([ready, abortPromise])

      // A cancellation/timeout may have landed while ready was resolving.
      if (controller.signal.aborted) {
        throw controller.signal.reason ?? new ScreenCancelledError()
      }

      // Next screen is stable: reveal it first, only then dismantle the old.
      next.element.removeAttribute(this.hiddenAttribute)
      next.element.setAttribute(this.activeAttribute, 'true')

      if (from) {
        from.element.removeAttribute(this.activeAttribute)
        await this.teardownScreen(from)
      }

      this.currentScreen = next
      this.onSwap?.({ from: from?.id ?? null, to: next.id })
      result = { swapped: true, reason: 'swapped', from: from?.id ?? null, to: next.id }
    } catch (error) {
      const reason = this.classify(error, controller.signal)
      await this.discardPending(next)
      result = {
        swapped: false,
        reason,
        from: from?.id ?? null,
        to: next.id,
        error,
      }
    } finally {
      if (timeoutTimer) {
        clearTimeout(timeoutTimer)
      }
      if (this.activeTransition === transition) {
        this.activeTransition = null
      }
    }

    return result
  }

  private classify(error: unknown, signal: AbortSignal): ScreenSwapReason {
    if (error instanceof ScreenTimeoutError || signal.reason instanceof ScreenTimeoutError) {
      return 'timeout'
    }
    if (error instanceof ScreenCancelledError || signal.aborted) {
      return 'cancelled'
    }
    return 'ready-failed'
  }

  private async discardPending(screen: Screen): Promise<void> {
    await this.teardownScreen(screen)
  }

  private async teardownScreen(screen: Screen): Promise<void> {
    try {
      await screen.dispose?.()
    } catch {
      // Teardown errors must not block the transition keeper.
    }
    if (screen.element.isConnected && screen.element.parentElement === this.container) {
      screen.element.remove()
    } else if (screen.element.isConnected) {
      screen.element.remove()
    }
  }
}

export function createScreenKeeper(options: ScreenKeeperOptions): ScreenKeeper {
  return new ScreenKeeper(options)
}
