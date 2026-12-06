import { createRoute } from '../../../../src/factory'
import { createMaintenanceToggleHandler } from '../../../../src/server/maintenance'
import { maintenanceStore } from '../../lib/maintenance'

// POST /maintenance/toggle — the control plane. It is never behind the
// write guard, so the switch can always be turned back off.
export const POST = createRoute(
  createMaintenanceToggleHandler(maintenanceStore, {
    redirectAfter: '/maintenance',
  })
)
