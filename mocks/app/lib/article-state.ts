import { StateStore } from '../../../src/client/state-box'
import type { StateBox } from '../../../src/client/state-box'

export const ARTICLE_PATH = '/article'
export const ARTICLE_RELEASE = '2026.12.6'

export interface ArticleMark {
  id: string
  author: string
  text: string
  at: number
}

export interface ArticleState {
  reads: number
  marks: ArticleMark[]
}

export const DEFAULT_ARTICLE_STATE: ArticleState = {
  reads: 128,
  marks: [],
}

const articleStore = new StateStore({ namespace: 'honox:article-state' })
let articleBox: StateBox<ArticleState> | null = null

/**
 * One box for the article, scoped by its path and release number. The read
 * count and the reader marks share the same sequenced envelope so every
 * window sees the same ordered state.
 */
export function getArticleBox(): StateBox<ArticleState> {
  if (!articleBox) {
    articleBox = articleStore.box<ArticleState>(ARTICLE_PATH, ARTICLE_RELEASE)
  }
  return articleBox
}

export function nextMarkId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}
