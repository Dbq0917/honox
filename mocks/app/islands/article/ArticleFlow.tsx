import { useEffect } from 'hono/jsx'
import { ScreenKeeper } from '../../../../src/client/screen-keeper'

const WARMUP_MS = 600

function buildScreenA(): HTMLElement {
  const screen = document.createElement('div')
  screen.setAttribute('data-flow-screen', 'a')
  screen.className = 'flow-screen flow-screen-a'
  screen.innerHTML =
    '<p>当前屏：文章正文（上一屏，切换期间保持不拆）</p><span data-flow-a-marker>screen-a-stable</span>'
  return screen
}

function buildScreenB(): { screen: HTMLElement; ready: Promise<void>; dispose: () => void } {
  const screen = document.createElement('div')
  screen.setAttribute('data-flow-screen', 'b')
  screen.className = 'flow-screen flow-screen-b'
  screen.innerHTML = '<p>下一屏：三层嵌套预热中…</p><span data-flow-b-status>warming</span>'

  let timer: ReturnType<typeof setTimeout> | null = null
  const ready = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      screen.setAttribute('data-flow-ready', 'true')
      const status = screen.querySelector('[data-flow-b-status]')
      if (status) {
        status.textContent = 'ready'
      }
      resolve()
    }, WARMUP_MS)
  })

  return {
    screen,
    ready,
    dispose: () => {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
    },
  }
}

export default function ArticleFlow() {
  useEffect(() => {
    const host = document.getElementById('article-flow-host')
    const nextButton = document.getElementById('article-flow-next')
    const exitButton = document.getElementById('article-flow-exit')
    if (!host || !nextButton || !exitButton) {
      return
    }

    const setFlowState = (state: string) => {
      host.setAttribute('data-flow-state', state)
    }

    const keeper = new ScreenKeeper({ container: host })
    const screenA = buildScreenA()
    void keeper.show({ id: 'flow-a', element: screenA, ready: Promise.resolve() }).then(() => {
      setFlowState('idle')
    })

    const handleNext = () => {
      const next = buildScreenB()
      setFlowState('loading')
      void keeper
        .show({ id: 'flow-b', element: next.screen, ready: next.ready, dispose: next.dispose })
        .then((result) => {
          setFlowState(result.swapped ? 'swapped' : result.reason)
        })
    }

    const handleExit = () => {
      keeper.exit()
      setFlowState('exit-requested')
    }

    nextButton.addEventListener('click', handleNext)
    exitButton.addEventListener('click', handleExit)

    return () => {
      nextButton.removeEventListener('click', handleNext)
      exitButton.removeEventListener('click', handleExit)
      void keeper.destroy()
    }
  }, [])

  return (
    <section id='article-flow' class='article-flow'>
      <h3>切屏守持与半路退出</h3>
      <div class='article-flow-controls'>
        <button type='button' id='article-flow-next' data-flow-action='next'>
          进入下一屏（预热 600ms）
        </button>
        <button type='button' id='article-flow-exit' data-flow-action='exit'>
          半路按退出
        </button>
      </div>
      <div id='article-flow-host' data-flow-status='' data-flow-state='idle' />
    </section>
  )
}
