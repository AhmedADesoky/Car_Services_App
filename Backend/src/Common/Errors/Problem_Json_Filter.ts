import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { Response } from 'express';

/** Error with a stable machine code, e.g. INVALID_CREDENTIALS, OUTSIDE_GEOFENCE. */
export class Api_Error extends HttpException {
  constructor(status: HttpStatus, readonly code: string, detail: string, readonly errors?: unknown[]) {
    super(detail, status);
  }
}

const DB_RULES: Record<string, [HttpStatus, string]> = {
  DRAWER_CLOSED: [HttpStatus.CONFLICT, 'The cash drawer of this branch is already closed for today. Ask the owner.'],
  PERIOD_LOCKED: [HttpStatus.CONFLICT, 'This month is locked by the accountant. Post the change in an open month.'],
};

/** A RAISE ... USING ERRCODE 'P0001' from a trigger whose message starts with a known code -> that code. */
export function dbRule(error: unknown): [HttpStatus, string, string] | null {
  const e = error as { code?: string; message?: string };
  if (e?.code !== 'P0001' || !e.message) return null;
  const key = e.message.split(' ')[0];
  const rule = DB_RULES[key];
  return rule ? [rule[0], key, rule[1]] : null;
}

/** Every error leaves the API as RFC 9457 application/problem+json (spec section 10). */
@Catch()
export class Problem_Json_Filter implements ExceptionFilter {
  private readonly logger = new Logger('Problem_Json_Filter');

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let code = 'INTERNAL_ERROR';
    let detail = 'Unexpected error';
    let errors: unknown[] | undefined;

    if (exception instanceof Api_Error) {
      status = exception.getStatus();
      code = exception.code;
      detail = exception.message;
      errors = exception.errors;
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      code = HttpStatus[status] ?? 'HTTP_ERROR';
      detail = exception.message;
    } else if (dbRule(exception)) {
      // business rules enforced inside the database (triggers): same answer whatever path wrote the row
      [status, code, detail] = dbRule(exception)!;
    } else {
      // Logs must never contain personal data (spec section 3.7) - message only.
      this.logger.error((exception as Error)?.message ?? String(exception));
    }

    response
      .status(status)
      .type('application/problem+json')
      .json({ type: `https://errors.carservices.app/${code}`, title: HttpStatus[status], status, code, detail, errors });
  }
}
