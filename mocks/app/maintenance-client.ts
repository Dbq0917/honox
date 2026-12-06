import { createMaintenanceController } from '../../src/client/maintenance-banner'

const root = document.querySelector<HTMLElement>('[data-maintenance-root]')

export const maintenanceController = createMaintenanceController({
  endpoint: '/maintenance/state',
  root,
  intervalMs: 2000,
  message: '发布维护中，写操作暂时关闭；本页已打开的标签会自动同步该提示。',
})

maintenanceController.start()

declare global {
  interface Window {
    __honoxMaintenance?: typeof maintenanceController
  }
}

window.__honoxMaintenance = maintenanceController
