/** A failure the public API may show as-is: the message is safe text, the status is the HTTP answer. */
export class ServiceError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}
