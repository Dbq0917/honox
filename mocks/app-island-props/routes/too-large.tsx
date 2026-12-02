import BigListIsland from '../islands/BigListIsland'

const ITEMS = Array.from({ length: 6000 }, (_, index) => ({
  id: index,
  name: `result-item-${index}`,
}))

export default function TooLargePage() {
  return <BigListIsland items={ITEMS} />
}
