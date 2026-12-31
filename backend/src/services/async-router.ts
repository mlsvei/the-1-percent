import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

// Express 4 doesn't notice when an async handler fails: no answer is ever
// sent, and the visitor's page waits forever. Routes on this router pass the
// failure to the error handler in index.ts, which answers with a message.
export function createRouter(): Router {
  const router = Router();
  for (const method of METHODS) {
    const original = router[method].bind(router) as (path: string, ...handlers: RequestHandler[]) => Router;
    (router as unknown as Record<string, unknown>)[method] = (path: string, ...handlers: RequestHandler[]) =>
      original(path, ...handlers.map(forwardFailure));
  }
  return router;
}

function forwardFailure(handler: RequestHandler): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve()
      .then(() => handler(req, res, next))
      .catch(next);
  };
}

export function errorHandler(error: unknown, _req: Request, res: Response, next: NextFunction): void {
  if (res.headersSent) {
    console.error(error);
    next(error);
    return;
  }
  // Set by express.json() when the request itself was malformed or too big.
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof status === 'number' && status >= 400 && status < 500) {
    res.status(status).json({ error: "That request couldn't be read. Please try again." });
    return;
  }
  console.error(error);
  res.status(500).json({ error: 'Something went wrong on our end. Please try again in a moment.' });
}
