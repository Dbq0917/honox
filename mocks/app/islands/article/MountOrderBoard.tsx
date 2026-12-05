import { useEffect, useState } from 'hono/jsx'
import { appMountQueue } from '../../lib/client-runtime'

const baseName = (label: string): string => label.split('/').pop() ?? label

export default function MountOrderBoard() {
  const [order, setOrder] = useState<string[]>(() => [...appMountQueue.executionOrder])

  useEffect(() => {
    let ticks = 0
    const timer = setInterval(() => {
      setOrder([...appMountQueue.executionOrder])
      ticks += 1
      if (appMountQueue.size === 0 || ticks > 60) {
        clearInterval(timer)
      }
    }, 50)
    return () => clearInterval(timer)
  }, [])

  return (
    <div id='mount-order-board' data-mount-order={order.join('>')}>
      <h3>挂载次序（按抵达先后）</h3>
      <ol data-mount-order-list>
        {order.map((label, index) => (
          <li key={`${label}-${index}`} data-mount-label={label}>
            {baseName(label)}
          </li>
        ))}
      </ol>
    </div>
  )
}
