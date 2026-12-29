/**
 * Errors whose messages are intentional product responses from the red-team
 * workbench. Anything else crossing the HTTP workbench boundary is replaced
 * with a fixed message so filesystem paths, SQL text and internal host
 * details do not become response data.
 */

export const REDTEAM_OPERATION_FAILED = "The red-team operation could not be completed.";

export class RedteamPublicError extends Error {
  constructor(message) {
    super(message);
    this.name = "RedteamPublicError";
  }
}

export function isPublicRedteamError(error) {
  // A copied module or another realm fails closed to the generic message.
  return error instanceof RedteamPublicError;
}

export function redteamPublicMessage(error, fallback = REDTEAM_OPERATION_FAILED) {
  return isPublicRedteamError(error) ? String(error.message) : fallback;
}
