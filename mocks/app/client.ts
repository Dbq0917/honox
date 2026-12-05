import { createClient } from '../../src/client'
import { appMountQueue } from './lib/client-runtime'

createClient({ mountQueue: appMountQueue }).then(() => {
  document.body.setAttribute('data-client-loaded', 'true')
})
