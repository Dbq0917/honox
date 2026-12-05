import ArticleFlow from '../../islands/article/ArticleFlow'
import Marks from '../../islands/article/Marks'
import MountOrderBoard from '../../islands/article/MountOrderBoard'
import ReadCount from '../../islands/article/ReadCount'
import WarmBlock from '../../islands/article/WarmBlock'

export default function ArticlePage() {
  return (
    <main id='article-page' data-article-path='/article' data-release='2026.12.6'>
      <header class='article-header'>
        <h1>岛屿式内容站：一篇三屏文章的状态与次序</h1>
        <ReadCount initial={128} />
      </header>

      <article class='article-body'>
        <section class='article-screen' data-screen='1'>
          <h2>第一屏</h2>
          <p>
            这是一篇用岛屿式渲染的文章。标题下的阅读计数由按路径与发布号封存的状态匣子保存，
            刷新、滑走再折回都不会从零跳。
          </p>
        </section>
        <section class='article-screen' data-screen='2'>
          <h2>第二屏</h2>
          <p>两块显示器并排打开同一篇文章时，标记写入带序号，旧落笔盖不掉新标记。</p>
        </section>
        <section class='article-screen' data-screen='3'>
          <h2>第三屏</h2>
          <p>滑过第三屏再折回去，各岛屿仍按抵达先后挂载，同一块只有一个推手。</p>
        </section>

        <section id='first-screen-blocks' aria-label='首屏三小块'>
          <h2>首屏三小块</h2>
          <div class='warm-blocks'>
            <WarmBlock index={0} label='预热块甲（慢）' delay={140} />
            <WarmBlock index={1} label='预热块乙（快）' delay={20} />
            <WarmBlock index={2} label='预热块丙（中）' delay={90} />
          </div>
          <MountOrderBoard />
        </section>

        <Marks author='同桌读者' />
        <ArticleFlow />
      </article>
    </main>
  )
}
