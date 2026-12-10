/** An error that maps directly to an HTTP response. */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export class ValidationError extends AppError {
  constructor(message: string) {
    super(400, "invalid_request", message);
  }
}
export class UnauthorizedError extends AppError {
  constructor(message = "Missing or invalid token") {
    super(401, "unauthorized", message);
  }
}
export class ForbiddenError extends AppError {
  constructor(message = "Insufficient role for this operation") {
    super(403, "forbidden", message);
  }
}
export class NotFoundError extends AppError {
  constructor(message = "Not found") {
    super(404, "not_found", message);
  }
}
export class ConflictError extends AppError {
  constructor(message: string) {
    super(409, "conflict", message);
  }
}
export class PayloadTooLargeError extends AppError {
  constructor(message: string) {
    super(413, "payload_too_large", message);
  }
}
export class UnsupportedMediaError extends AppError {
  constructor(message: string) {
    super(415, "unsupported_media", message);
  }
}
export class UnavailableError extends AppError {
  constructor(message = "Service temporarily unavailable") {
    super(503, "unavailable", message);
  }
}
export class TooManyRequestsError extends AppError {
  constructor(message = "Too many requests, try again later") {
    super(429, "rate_limited", message);
  }
}
