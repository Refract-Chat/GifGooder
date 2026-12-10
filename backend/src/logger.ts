import { pino, type Logger } from 'pino';

export function createLogger(level: string): Logger {
  const dev = process.env.NODE_ENV === 'development';
  return pino({
    level,
    redact: ['req.headers.authorization', 'req.headers.cookie'],
    ...(dev ? { transport: { target: 'pino-pretty', options: { colorize: true } } } : {}),
  });
}
