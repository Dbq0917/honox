import { createRoute } from '../../../../src/factory'
import { maintenanceStore } from '../../lib/maintenance'

// GET /maintenance/state — the single JSON source polled by the live header
// and read by the page/API checks. It is the same store the guard uses.
export default createRoute((c) => {
  c.header('Cache-Control', 'no-store')
  c.header('X-Maintenance-Source', 'shared-file-store')
  return c.json(maintenanceStore.getState())
})
