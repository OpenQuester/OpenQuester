import type { ServerOptions } from "socket.io";

export function socketOriginOptions(
  origins: string[]
): Pick<ServerOptions, "cors" | "allowRequest"> {
  const allowAll = origins.includes("*");

  return {
    cors: { origin: allowAll ? true : origins },
    // WebSocket upgrades need an explicit decision, independent of CORS response headers.
    allowRequest: (request, callback) => {
      const origin = request.headers.origin;
      callback(null, origin === undefined || allowAll || origins.includes(origin));
    }
  };
}
