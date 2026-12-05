import { useEffect, useState } from 'hono/jsx'
import { DEFAULT_ARTICLE_STATE, getArticleBox } from '../../lib/article-state'
import type { ArticleState } from '../../lib/article-state'

export default function ReadCount({ initial = DEFAULT_ARTICLE_STATE.reads }: { initial?: number }) {
  const box = getArticleBox()
  const [reads, setReads] = useState<number>(() => box.get()?.reads ?? initial)

  useEffect(() => {
    return box.subscribe((data: ArticleState | undefined) => {
      if (data && Number.isFinite(data.reads)) {
        setReads(data.reads)
      }
    })
  }, [box])

  const increment = () => {
    const current = box.get() ?? { ...DEFAULT_ARTICLE_STATE }
    const next: ArticleState = { ...current, reads: current.reads + 1 }
    box.set(next)
    setReads(next.reads)
  }

  return (
    <div id='article-read-count' data-read-count={reads}>
      <p class='read-count-line'>
        标题下阅读计数：<span data-read-count-value>{reads}</span>
      </p>
      <button type='button' id='article-read-plus' onClick={increment}>
        读一次
      </button>
    </div>
  )
}
