import { userId } from "domain/types/ids";

export interface SocketRedisUserData {
  id: userId;
  sessionVersion?: number;
  gameId: string | null;
  mutedUntil?: string | null;
}
