import type { Socket } from "socket.io-client";
import type { SocketAuthDTO } from "domain/types/dto/auth/SocketAuthDTO";
import { TEST_TIMEOUTS } from "tests/utils/TestTimeouts";

export async function socketCredentials(socket: Socket): Promise<SocketAuthDTO> {
  const socketId = socket.id;
  if (!socketId) {
    throw new Error("Socket must be connected before authentication");
  }
  const challenge = await socket
    .timeout(TEST_TIMEOUTS.SOCKET_EVENT_WAIT_MS)
    .emitWithAck("auth-challenge");
  return { socketId, challenge };
}
