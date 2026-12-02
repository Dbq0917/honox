type ListItem = {
  id: number
  name: string
}

export default function BigListIsland({ items }: { items: ListItem[] }) {
  return (
    <div id='big-list' data-count={items.length}>
      <ul>
        {items.slice(0, 3).map((item) => (
          <li key={item.id}>{item.name}</li>
        ))}
      </ul>
      <p>Total: {items.length}</p>
    </div>
  )
}
