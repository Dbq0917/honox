export default function SecretPropsIsland(props: { name: string; loginToken: string }) {
  return (
    <div id='secret-island'>
      <p>{props.name}</p>
    </div>
  )
}
