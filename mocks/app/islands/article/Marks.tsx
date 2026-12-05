import { useEffect, useState } from 'hono/jsx'
import { DEFAULT_ARTICLE_STATE, getArticleBox, nextMarkId } from '../../lib/article-state'
import type { ArticleMark, ArticleState } from '../../lib/article-state'

export default function Marks({ author = '同桌读者' }: { author?: string }) {
  const box = getArticleBox()
  const [marks, setMarks] = useState<ArticleMark[]>(() => box.get()?.marks ?? [])
  const [draft, setDraft] = useState('')

  useEffect(() => {
    return box.subscribe((data: ArticleState | undefined) => {
      if (data && Array.isArray(data.marks)) {
        setMarks(data.marks)
      }
    })
  }, [box])

  const addMark = () => {
    const text = draft.trim()
    if (!text) {
      return
    }
    const current = box.get() ?? { ...DEFAULT_ARTICLE_STATE }
    const mark: ArticleMark = {
      id: nextMarkId(),
      author,
      text,
      at: Date.now(),
    }
    const next: ArticleState = { ...current, marks: [...current.marks, mark] }
    box.set(next)
    setMarks(next.marks)
    setDraft('')
  }

  return (
    <section id='article-marks' data-marks-count={marks.length}>
      <h3>读者标记（双窗口同步）</h3>
      <ul data-marks-list>
        {marks.map((mark) => (
          <li key={mark.id} data-mark-id={mark.id} data-mark-author={mark.author}>
            <strong>{mark.author}</strong>：<span data-mark-text>{mark.text}</span>
          </li>
        ))}
      </ul>
      <div class='marks-editor'>
        <input
          id='mark-input'
          value={draft}
          placeholder='写下你的标记'
          onInput={(event) => setDraft((event.target as HTMLInputElement).value)}
        />
        <button type='button' id='mark-add' onClick={addMark}>
          添加标记
        </button>
      </div>
    </section>
  )
}
