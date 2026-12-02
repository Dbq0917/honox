import { jsxRenderer } from 'hono/jsx-renderer'

export default jsxRenderer(({ children }) => {
  return (
    <html>
      <head>
        <title>Island Props Fixture</title>
      </head>
      <body>{children}</body>
    </html>
  )
})
