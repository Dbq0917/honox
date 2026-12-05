import { createMountQueue } from '../../../src/client/mount-queue'

/**
 * Shared arrival-order mount queue for the mock content site. The client
 * entry passes it to `createClient` and the order board reads its log.
 */
export const appMountQueue = createMountQueue()
