import type { ErrorRequestHandler, RequestHandler } from 'express';
import multer from 'multer';
import type { Logger } from 'pino';
import type { ZodType } from 'zod';
import { AppError, NotFoundError, ValidationError } from './errors.js';

/** Parse `data` with a zod schema, turning failures into a 400. */
export function parse<T>(schema: ZodType<T>, data: unknown): T {
  const r = schema.safeParse(data);
  if (r.success) return r.data;
  const msg = r.error.issues
    .slice(0, 5)
    .map((i) => `${i.path.map(String).join('.') || 'request'}: ${i.message}`)
    .join('; ');
  throw new ValidationError(msg);
}

export const notFoundHandler: RequestHandler = () => {
  throw new NotFoundError('Route not found');
};

export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (err, req, res, next) => {
    if (res.headersSent) return next(err);

    let status = 500;
    let code = 'internal_error';
    let message = 'Internal server error';

    if (err instanceof AppError) {
      ({ status, code, message } = err);
    } else if (err instanceof multer.MulterError) {
      status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
      code = status === 413 ? 'payload_too_large' : 'invalid_request';
      message = err.code === 'LIMIT_FILE_SIZE' ? 'Uploaded file is too large' : err.message;
    } else if (err?.type === 'entity.parse.failed') {
      status = 400;
      code = 'invalid_request';
      message = 'Request body is not valid JSON';
    } else if (err?.type === 'entity.too.large') {
      status = 413;
      code = 'payload_too_large';
      message = 'Request body is too large';
    } else {
      logger.error({ err, url: req.originalUrl, method: req.method }, 'unhandled error');
    }
    res.status(status).json({ error: { code, message } });
  };
}
