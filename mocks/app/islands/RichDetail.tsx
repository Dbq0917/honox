import { useState } from 'hono/jsx'

type RichDetailProps = {
  title: string
  createdAt: Date
  metadata: Map<string, number>
  tags: Set<string>
}

export default function RichDetail({ title, createdAt, metadata, tags }: RichDetailProps) {
  const [clicks, setClicks] = useState(0)
  const isDate = createdAt instanceof Date
  const isMap = metadata instanceof Map
  const isSet = tags instanceof Set

  return (
    <div id='rich-detail'>
      <h1>{title}</h1>
      <p data-testid='date-type'>{isDate ? 'Date' : typeof createdAt}</p>
      <p data-testid='date-value'>{isDate ? createdAt.toISOString() : String(createdAt)}</p>
      <p data-testid='map-type'>{isMap ? 'Map' : 'plain-object'}</p>
      <p data-testid='map-views'>{isMap ? metadata.get('views') : 'missing'}</p>
      <p data-testid='set-type'>{isSet ? 'Set' : 'plain-object'}</p>
      <p data-testid='tags-value'>{isSet ? [...tags].join(',') : ''}</p>
      <button type='button' onClick={() => setClicks(clicks + 1)}>
        Increment
      </button>
      <p data-testid='clicks'>{clicks}</p>
    </div>
  )
}
