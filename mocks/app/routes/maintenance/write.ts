import type { Context } from 'hono'
import { maintenanceWriteGuard } from '../../lib/maintenance'

// POST /maintenance/write — the representative business write behind the
// form on /maintenance. The shared guard returns 503 while the switch is on.
export const POST = [
  maintenanceWriteGuard,
  async (c: Context) => {
    const body = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>)
    const content = typeof body.content === 'string' ? body.content : ''
    return c.json({ ok: true, message: '写入成功', content, at: new Date().toISOString() }, 201)
  },
]
