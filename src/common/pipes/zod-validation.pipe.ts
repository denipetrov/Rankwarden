import { BadRequestException, Injectable, Logger, type PipeTransform } from '@nestjs/common';
import type { ZodType } from 'zod';

export interface ZodValidationPipeOptions {
  /** The 400's `message`. */
  message?: string;
  /**
   * Logs every refusal at error under this context: for bodies only Soulseeker
   * sends, where a 400 means the two schemas have drifted. The field paths and
   * zod's messages only, never a value.
   */
  logAs?: string;
}

/** Validates a request body against a zod schema, reporting every bad field at once. */
@Injectable()
export class ZodValidationPipe<T> implements PipeTransform<unknown, T> {
  private readonly logger: Logger | null;

  constructor(
    private readonly schema: ZodType<T>,
    private readonly options: ZodValidationPipeOptions = {},
  ) {
    this.logger = options.logAs ? new Logger(options.logAs) : null;
  }

  transform(value: unknown): T {
    const result = this.schema.safeParse(value);

    if (!result.success) {
      const message = this.options.message ?? 'Invalid character payload';
      const issues = result.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      }));
      this.logger?.error(
        `${message}: ${issues.map((issue) => `${issue.path || '(body)'} ${issue.message}`).join('; ')}`,
      );

      throw new BadRequestException({ message, issues });
    }

    return result.data;
  }
}
