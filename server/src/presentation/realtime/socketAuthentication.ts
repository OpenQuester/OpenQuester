import { randomBytes } from "node:crypto";
import type { Namespace, Socket } from "socket.io";

import type { SocketAuthDTO } from "domain/types/dto/auth/SocketAuthDTO";
import { SocketIOEvents } from "domain/enums/SocketIOEvents";

const VERIFY = "socket:verify-connection";
const CHALLENGE_MS = 30_000;
type Claim = SocketAuthDTO & { userId: number };

// Keep the secret on the connection owner. Socket.IO serializes socket.data
// to other servers during room lookups.
const challenges = new WeakMap<Socket, { value: string; expires: number }>();

export function registerSocketAuthentication(namespace: Namespace): void {
  namespace.on("connection", (socket) => {
    socket.on(SocketIOEvents.AUTH_CHALLENGE, (reply: unknown) => {
      if (typeof reply !== "function") {
        return;
      }
      const value = randomBytes(32).toString("hex");
      challenges.set(socket, { value, expires: Date.now() + CHALLENGE_MS });
      reply(value);
    });
  });
  namespace.on(VERIFY, (claim: Claim, reply: (accepted: boolean) => void) => {
    reply(consume(namespace, claim));
  });
}

function consume(namespace: Namespace, claim: Claim): boolean {
  const socket = namespace.sockets.get(claim.socketId);
  if (!socket?.connected || (socket.userId !== undefined && socket.userId !== claim.userId)) {
    return false;
  }
  const issued = challenges.get(socket);
  if (!issued || issued.expires <= Date.now() || issued.value !== claim.challenge) {
    return false;
  }

  challenges.delete(socket);
  // Pin the identity while HTTP installs the Redis binding. Dispatch still
  // requires a current binding and account session.
  socket.userId = claim.userId;
  return true;
}

export async function claimSocket(namespace: Namespace, claim: Claim): Promise<boolean> {
  if (namespace.sockets.has(claim.socketId)) {
    return consume(namespace, claim);
  }
  if ((await namespace.adapter.serverCount()) <= 1) {
    return false;
  }

  const replies = await namespace.serverSideEmitWithAck(VERIFY, claim);
  return replies.some((accepted) => accepted === true);
}
