import type { ErrorHandler } from 'hono'

const handler: ErrorHandler = (error, c) => {
  return c.render(<h1>Island props error: {error.message}</h1>)
}

export default handler
