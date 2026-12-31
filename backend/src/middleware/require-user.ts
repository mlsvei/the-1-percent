import type { NextFunction, Response } from 'express';
import { isSessionCurrent, verifyAuthToken } from '../services/auth.js';
import type { AuthenticatedRequest } from '../types.js';

export async function requireUser(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const authHeader = req.header('authorization');
  if (!authHeader?.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing bearer token' });
    return;
  }

  let payload;
  try {
    payload = verifyAuthToken(authHeader.slice('Bearer '.length).trim());
  } catch (error) {
    res.status(401).json({ error: (error as Error).message || 'Invalid auth token' });
    return;
  }

  // Outside the try: a database hiccup here must not sign anyone out.
  if (!(await isSessionCurrent(payload))) {
    res.status(401).json({ error: 'You were signed out because your password changed. Please log in again.' });
    return;
  }

  req.userId = payload.sub;
  req.userEmail = payload.email;
  next();
}
