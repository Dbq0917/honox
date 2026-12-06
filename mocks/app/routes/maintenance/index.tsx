import type { Context } from 'hono'
import { MaintenanceBanner } from '../../../../src/server/maintenance'
import { maintenanceStore } from '../../lib/maintenance'

const PAGE_STYLES = `
  .maintenance-page { max-width: 56rem; margin: 0 auto; padding: 1.5rem; display: grid; gap: 1.25rem; }
  .maintenance-page h1 { font-size: 1.6rem; margin: 0; }
  .maintenance-page h2 { font-size: 1.1rem; margin: 0 0 .75rem; }
  .panel { border: 1px solid #d7dde8; border-radius: 12px; padding: 1.25rem; background: #fff; }
  .mode-pill { display: inline-block; padding: .15rem .6rem; border-radius: 999px; font-weight: 700; font-size: .85rem; }
  .mode-pill.is-on { background: #fef3c7; color: #92400e; border: 1px solid #f59e0b; }
  .mode-pill.is-off { background: #dcfce7; color: #166534; border: 1px solid #22c55e; }
  .btn-row { display: flex; gap: .75rem; flex-wrap: wrap; margin-top: .75rem; }
  button { font: inherit; padding: .55rem 1rem; border-radius: 8px; border: 1px solid #334155; background: #0f172a; color: #fff; cursor: pointer; }
  button[disabled] { opacity: .45; cursor: not-allowed; }
  button.danger { background: #b91c1c; border-color: #b91c1c; }
  button.safe { background: #15803d; border-color: #15803d; }
  form.write-form { display: flex; gap: .75rem; align-items: end; flex-wrap: wrap; }
  form.write-form label { display: grid; gap: .35rem; flex: 1; min-width: 16rem; }
  input[type=text], input:not([type]) { font: inherit; padding: .5rem .65rem; border: 1px solid #cbd5e1; border-radius: 8px; }
  .hint { color: #64748b; font-size: .85rem; margin: .75rem 0 0; }
  .flash { padding: .6rem .85rem; border-radius: 8px; background: #eff6ff; border: 1px solid #93c5fd; color: #1e3a8a; }
  .audit-log { list-style: none; margin: 0; padding: 0; display: grid; gap: .4rem; font-size: .85rem; }
  .audit-log li { display: flex; gap: .6rem; flex-wrap: wrap; padding: .45rem .6rem; border-radius: 8px; background: #f8fafc; border: 1px solid #e2e8f0; }
  .audit-log time { color: #64748b; font-variant-numeric: tabular-nums; }
  .muted { color: #94a3b8; }
  .honox-maintenance-banner { display: flex; gap: .75rem; align-items: center; padding: .7rem 1.25rem; background: #b45309; color: #fff; font-weight: 600; }
  .honox-maintenance-banner__badge { background: #f59e0b; color: #1c1917; border-radius: 999px; padding: .1rem .6rem; font-size: .8rem; font-weight: 800; }
  .honox-maintenance-form-notice { margin: .6rem 0; padding: .6rem .85rem; border-radius: 8px; background: #fef2f2; border: 1px solid #fca5a5; color: #991b1b; }
`

export default function MaintenancePage(c: Context) {
  const state = maintenanceStore.getState()
  const entries = maintenanceStore.readLog(12).reverse()
  const justChanged = c.req.query('mode')

  return (
    <main class='maintenance-page' data-maintenance-page=''>
      <style>{PAGE_STYLES}</style>
      <h1>发版维护开关</h1>
      <MaintenanceBanner state={state} />
      {justChanged ? (
        <div class='flash' role='status'>
          开关已切换为：
          {justChanged === 'maintenance' ? '维护中（所有实例拒绝写入）' : '正常（恢复写入）'}
        </div>
      ) : null}

      <section class='panel'>
        <h2>当前模式（页头 / 接口 / 拦截共用同一份状态）</h2>
        <p>
          <span
            class={state.enabled ? 'mode-pill is-on' : 'mode-pill is-off'}
            data-page-mode={state.mode}
          >
            {state.enabled ? '维护中 · 写入已关闭' : '正常 · 可写入'}
          </span>
          <span class='muted'>
            {' '}
            revision={state.revision} · updatedAt={state.updatedAt ?? '—'}
          </span>
        </p>
        <form
          method='post'
          action='/maintenance/toggle'
          data-maintenance-control='true'
          class='switch-form'
        >
          <input type='hidden' name='reason' value='控制面板切换' />
          <div class='btn-row'>
            <button
              type='submit'
              name='enabled'
              value='true'
              class='danger'
              disabled={state.enabled}
            >
              开启维护（关闭所有写入口）
            </button>
            <button
              type='submit'
              name='enabled'
              value='false'
              class='safe'
              disabled={!state.enabled}
            >
              关闭维护（恢复写入）
            </button>
          </div>
        </form>
      </section>

      <section class='panel'>
        <h2>底下的业务表单（写入口）</h2>
        <form
          method='post'
          action='/maintenance/write'
          class='write-form'
          data-business-write-form=''
        >
          <label>
            提交内容
            <input type='text' name='content' placeholder='例如：发布前最后一条备注' />
          </label>
          <button type='submit'>提交写入</button>
        </form>
        <p class='hint'>
          维护开启时服务端对 <code>POST /maintenance/write</code> 返回
          503；已打开的标签页由页头脚本轮询
          <code>GET /maintenance/state</code> 并即时提示、拦截提交。
        </p>
      </section>

      <section class='panel'>
        <h2>开关日志（JSON Lines 审计）</h2>
        {entries.length === 0 ? (
          <p class='muted'>还没有切换记录。</p>
        ) : (
          <ol class='audit-log' data-maintenance-log=''>
            {entries.map((entry) => (
              <li
                key={`${entry.ts}-${entry.kind}-${entry.revision ?? ''}`}
                data-log-kind={entry.kind}
              >
                <time>{entry.ts}</time>
                <span>
                  {entry.kind}
                  {entry.from
                    ? ` ${entry.from} → ${entry.to ?? ''}`
                    : entry.to
                      ? ` → ${entry.to}`
                      : ''}
                </span>
                {entry.reason ? <span>原因：{entry.reason}</span> : null}
                {entry.detail ? <span class='muted'>{entry.detail}</span> : null}
                <span class='muted'>来源实例：{entry.source}</span>
              </li>
            ))}
          </ol>
        )}
      </section>
      <script type='module' src='/app/maintenance-client.ts'></script>
    </main>
  )
}
