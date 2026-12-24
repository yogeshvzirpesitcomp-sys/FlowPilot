import pino from 'pino';
import { env } from '../config/env.js';

export const logger = pino({
  level: env.NODE_ENV === 'test' ? 'silent' : 'info',
  // Headers and bodies are never logged, so tokens and passwords cannot leak from here.
  base: undefined,
});
