import { useState } from 'hono/jsx'

type RichPropsIslandProps = {
  title: string
  createdAt: Date
  metadata: Map<string, number>
  tags: Set<string>
}

export default function RichPropsIsland({
  title,
  createdAt,
  metadata,
  tags,
}: RichPropsIslandProps) {
  const [clicks, setClicks] = useState(0)
  const entries = [...metadata.entries()]

  return (
    <div id='rich-detail' data-title={title}>
      <h2>{title}</h2>
      <p data-created-at={createdAt.toISOString()}>{createdAt.toISOString()}</p>
      <ul>
        {entries.map(([key, value]) => (
          <li key={key}>
            {key}: {value}
          </li>
        ))}
      </ul>
      <p data-tags={[...tags].join(',')}>{[...tags].join(' | ')}</p>
      <button type='button' onClick={() => setClicks(clicks + 1)}>
        Clicked {clicks} times
      </button>
    </div>
  )
}
