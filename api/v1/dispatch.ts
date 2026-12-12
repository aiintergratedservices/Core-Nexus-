import type { VercelRequest, VercelResponse } from "@vercel/node";
import { createApiHandler, resolveApiDispatchUrl } from "../../server/src/api.js";

const handler = createApiHandler();

/**
 * Vercel rewrite target for every API route containing two or more path
 * segments after /api/v1. The canonical handler still owns all validation and
 * authorization; this file only restores the path captured by vercel.json.
 */
export default async function dispatch(req: VercelRequest, res: VercelResponse) {
  const routedUrl = resolveApiDispatchUrl(req.url ?? "/api/v1/dispatch");
  if (!routedUrl) {
    return res.status(400).json({
      error: { code: "INVALID_ROUTE", message: "The API route is invalid." }
    });
  }
  req.url = routedUrl;
  return handler(req, res);
}
