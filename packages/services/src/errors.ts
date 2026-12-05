export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code = 'error',
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export const notFound = (what = 'Not found') => new HttpError(404, what, 'not_found');
export const forbidden = (what = 'You do not have permission to do that.') => new HttpError(403, what, 'forbidden');
export const badRequest = (what: string) => new HttpError(400, what, 'invalid');
export const conflict = (what: string) => new HttpError(409, what, 'conflict');
