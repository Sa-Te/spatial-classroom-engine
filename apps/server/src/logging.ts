export type LogSink = (line: string) => void;

export interface LoggerOptions {
  readonly sink?: LogSink;
  readonly now?: () => Date;
}

/**
 * The closed log field set (P6-log-fields). No index signature: an extra key
 * is a type error, not a convention. Request fields are optional so a startup
 * message can log without pretending to be a request line.
 */
export interface LogFields {
  readonly msg: string;
  readonly requestId?: string;
  readonly method?: string;
  readonly route?: string;
  readonly status?: number;
  readonly durationMs?: number;
}

export type LogLevel = 'info' | 'warn' | 'error';

export interface Logger {
  info(fields: LogFields): void;
  warn(fields: LogFields): void;
  error(fields: LogFields): void;
}

function defaultSink(line: string): void {
  process.stdout.write(line);
}

/**
 * One hand-rolled logger (P6-log-mechanism): Fastify's default serializer logs
 * headers, so the server keeps `logger: false` and writes one JSON line per call.
 * Config is constructor-injected (`sink`, `now`), never an environment variable
 * (P6-log-config). `now` is read on each call so an injected clock stays exact.
 */
export function createLogger({
  sink = defaultSink,
  now = () => new Date(),
}: LoggerOptions = {}): Logger {
  const write = (level: LogLevel): ((fields: LogFields) => void) => {
    return ({ msg, ...rest }) => {
      const record = {
        level,
        msg,
        time: now().toISOString(),
        ...rest,
      };
      sink(`${JSON.stringify(record)}\n`);
    };
  };

  return {
    info: write('info'),
    warn: write('warn'),
    error: write('error'),
  };
}
