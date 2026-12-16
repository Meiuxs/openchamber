import express from 'express';

import type { Request, Response } from '../shared/http-contracts.js';
import { errorStatusOf } from './db-error.js';

export const jsonBody = (limit: string) => {
  const parse = express.json({ limit });
  return (req: Request, res: Response, next: () => void) => {
    const rawContentType = req.get('content-type');
    const contentType = (Array.isArray(rawContentType) ? rawContentType[0] : rawContentType) ?? '';
    if (!contentType.toLowerCase().startsWith('application/json')) {
      res.status(400).json({ ok: false, error: 'Content-Type must be application/json' });
      return;
    }
    parse(req, res, (cause?: unknown) => {
      if (cause) {
        const status = errorStatusOf(cause) === 413 ? 413 : 400;
        res.status(status).json({ ok: false, error: status === 413 ? 'Request body is too large' : 'Request body is not valid JSON' });
        return;
      }
      next();
    });
  };
};
