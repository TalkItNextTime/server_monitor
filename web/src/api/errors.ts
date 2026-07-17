import type { APIErrorBody } from './types'

export class APIError extends Error {
  readonly status: number
  readonly code: string
  readonly body?: APIErrorBody

  constructor(status: number, code: string, message: string, body?: APIErrorBody) {
    super(message)
    this.name = 'APIError'
    this.status = status
    this.code = code
    this.body = body
  }

  get isUnauthorized() {
    return this.status === 401
  }

  get isForbidden() {
    return this.status === 403
  }

  get isRateLimited() {
    return this.status === 429
  }
}

export function isAPIError(err: unknown): err is APIError {
  return err instanceof APIError
}
