import { useEffect, useState } from 'hono/jsx'

export default function WarmBlock({
  index = 0,
  label = '预热块',
  delay = 120,
}: {
  index?: number
  label?: string
  delay?: number
}) {
  const [ready, setReady] = useState(false)

  useEffect(() => {
    const timer = setTimeout(() => setReady(true), delay)
    return () => clearTimeout(timer)
  }, [delay])

  return (
    <div
      class='warm-block'
      id={`warm-block-${index}`}
      data-warm-index={index}
      data-warm-state={ready ? 'ready' : 'warming'}
    >
      <span class='warm-block-label'>{label}</span>
      <span class='warm-block-status' data-warm-status>
        {ready ? '已挂上' : '预热中'}
      </span>
    </div>
  )
}
