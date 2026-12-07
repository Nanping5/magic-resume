import {
  authenticateRequest,
  createUnauthorizedResponse,
  type PublicUser,
} from "./auth";
import { enforceRateLimit, type RateLimitPolicy } from "./rate-limit";

export interface AuthorizedRouteContext {
  user: PublicUser;
}

/**
 * Shared guard for authenticated API endpoints:
 * verifies JWT session (including server-side token_version) first, then enforces
 * per-user rate limiting before invoking the endpoint handler.
 */
export function withAuthenticatedRoute(
  request: Request,
  policy: RateLimitPolicy,
  handler: (ctx: AuthorizedRouteContext) => Promise<Response> | Response
): Promise<Response> | Response {
  const auth = authenticateRequest(request);
  if (!auth) {
    return createUnauthorizedResponse();
  }

  const rateLimited = enforceRateLimit(request, policy, auth.user.id);
  if (rateLimited) {
    return rateLimited;
  }

  return handler({ user: auth.user });
}
