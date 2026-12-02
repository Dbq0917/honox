import RichDetail from '../islands/RichDetail'

export default function RichDetailPage() {
  return (
    <div>
      <h1>Rich Detail</h1>
      <RichDetail
        title='Rich Detail Page'
        createdAt={new Date('2026-12-03T08:30:00.000Z')}
        metadata={
          new Map<string, number>([
            ['views', 2048],
            ['likes', 512],
          ])
        }
        tags={new Set(['breaking', 'featured'])}
      />
    </div>
  )
}
