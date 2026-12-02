import RichPropsIsland from '../islands/RichPropsIsland'

export default function RichPropsPage() {
  return (
    <RichPropsIsland
      title='Detail Page'
      createdAt={new Date('2026-12-03T08:30:00.000Z')}
      metadata={
        new Map<string, number>([
          ['views', 2048],
          ['likes', 512],
        ])
      }
      tags={new Set(['breaking', 'featured'])}
    />
  )
}
