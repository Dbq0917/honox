import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMaintenanceStore, maintenanceGuard } from '../../../src/server/maintenance'

/**
 * Single switch source for the demo app. Every route, the global page header
 * and the write guard import this same store; the state lives in a file so
 * multiple server processes/instances and restarts share it.
 *
 * Override the directory with HONOX_MAINTENANCE_DIR when probing a running
 * server or pointing several instances at one shared directory.
 */
const dataDir = process.env.HONOX_MAINTENANCE_DIR ?? join(tmpdir(), 'honox-maintenance-demo')

export const maintenanceStore = createMaintenanceStore({
  dataDir,
  instanceId: `demo-${hostname()}-${process.pid}`,
})

export const maintenanceWriteGuard = maintenanceGuard({
  store: maintenanceStore,
  message: '发布维护中，演示表单的写入已被拒绝；请关闭维护开关后再提交。',
})
