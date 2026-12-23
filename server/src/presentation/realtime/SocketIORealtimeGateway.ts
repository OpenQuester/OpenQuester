import { type Namespace } from "socket.io";

import { type RealtimeEvent, RealtimeEventTarget } from "application/ports/realtime/RealtimeEvent";
import {
  type RealtimeGateway,
  type GameAccessRemoval,
  type SocketRuntimeContextUpdate
} from "application/ports/realtime/RealtimeGateway";
import {
  SOCKET_RUNTIME_CONTEXT_UPDATE_EVENT,
  USER_NOTIFICATION_ROOM_PREFIX
} from "domain/constants/socket";
import { ServerError } from "domain/errors/ServerError";

const DISCONNECT_OWNED_SOCKET = "socket:disconnect-owned";
const REMOVE_GAME_ACCESS = "socket:remove-game-access";

export class SocketIORealtimeGateway implements RealtimeGateway {
  constructor(private readonly namespace: Namespace) {
    this.namespace.on(
      REMOVE_GAME_ACCESS,
      async (removal: GameAccessRemoval, done: (ok: boolean) => void) => {
        try {
          await this.removeLocalGameAccess(removal);
        } catch {
          done(false);
          return;
        }
        done(true);
      }
    );
    this.namespace.on(DISCONNECT_OWNED_SOCKET, (socketId: string, userId: number) => {
      this.disconnectLocalSocket(socketId, userId);
    });
    this.namespace.on(SOCKET_RUNTIME_CONTEXT_UPDATE_EVENT, (update: SocketRuntimeContextUpdate) => {
      this._applySocketContext(update);
    });
  }

  public publish(event: RealtimeEvent): void {
    switch (event.target) {
      case RealtimeEventTarget.ALL:
        this.namespace.emit(event.event, event.payload);
        return;
      case RealtimeEventTarget.ROOM:
        if (!event.roomId) {
          throw new ServerError("Realtime room event requires roomId");
        }
        this.namespace.to(event.roomId).emit(event.event, event.payload);
        return;
      case RealtimeEventTarget.SOCKET:
        if (!event.socketId) {
          throw new ServerError("Realtime socket event requires socketId");
        }
        this.namespace.to(event.socketId).emit(event.event, event.payload);
        return;
    }
  }

  public publishMany(events: RealtimeEvent[]): void {
    for (const event of events) {
      this.publish(event);
    }
  }

  public joinRoom(socketId: string, roomId: string): void {
    this.namespace.in(socketId).socketsJoin(roomId);
  }

  public leaveRoom(socketId: string, roomId: string): void {
    this.namespace.in(socketId).socketsLeave(roomId);
  }

  public async removeGameAccess(removal: GameAccessRemoval): Promise<void> {
    await this.removeLocalGameAccess(removal);
    if ((await this.namespace.adapter.serverCount()) > 1) {
      const replies = await this.namespace.serverSideEmitWithAck(REMOVE_GAME_ACCESS, removal);
      if (replies.some((ok) => !ok)) {
        throw new ServerError("Could not remove game access on all servers");
      }
    }
  }

  private async removeLocalGameAccess(removal: GameAccessRemoval): Promise<void> {
    const { gameId, userId, socketId } = removal;
    const members = new Set(this.namespace.adapter.rooms.get(gameId));
    if (socketId) {
      members.add(socketId);
    }
    for (const id of members) {
      const socket = this.namespace.sockets.get(id);
      if (socket?.userId !== userId) {
        continue;
      }

      // A previously departed peer may no longer be in the roster. Remove
      // the actual subscriptions, preserving the socket's own delivery room.
      const rooms = [gameId];
      if (!socket.gameId || socket.gameId === gameId) {
        socket.gameId = null;
        rooms.push(
          ...[...socket.rooms].filter((room) => room.startsWith(USER_NOTIFICATION_ROOM_PREFIX))
        );
      }
      try {
        await Promise.all(rooms.map((room) => socket.leave(room)));
      } catch {
        // A failed room removal must not leave a live subscriber behind.
        socket.disconnect(true);
      }
    }
  }

  public disconnectSocket(socketId: string, userId: number): void {
    this.disconnectLocalSocket(socketId, userId);
    this.namespace.serverSideEmit(DISCONNECT_OWNED_SOCKET, socketId, userId);
  }

  private disconnectLocalSocket(socketId: string, userId: number): void {
    // A room can share a socket ID. Only its owning connection may be removed.
    const socket = this.namespace.sockets.get(socketId);
    if (socket?.userId === userId) {
      socket.disconnect(true);
    }
  }

  public updateSocketContext(update: SocketRuntimeContextUpdate): void {
    this._applySocketContext(update);
    this.namespace.serverSideEmit(SOCKET_RUNTIME_CONTEXT_UPDATE_EVENT, update);
  }

  public async getRoomSocketIds(roomId: string): Promise<string[]> {
    const sockets = await this.namespace.in(roomId).fetchSockets();
    return sockets.map((socket) => socket.id);
  }

  public getOnlineSocketCount(): number {
    // Counts only sockets connected to this server process.
    return this.namespace.sockets.size;
  }

  /*
   * Runtime context updates are sent to every server instance.
   * Each instance applies the update only when that socket exists locally.
   */
  private _applySocketContext(update: SocketRuntimeContextUpdate): void {
    const socket = this.namespace.sockets.get(update.socketId);
    if (!socket) {
      return;
    }

    if (update.userId !== undefined) {
      socket.userId = update.userId;
    }
    if (update.gameId !== undefined) {
      socket.gameId = update.gameId;
    }
    if (update.profileRooms) {
      // The new roster owns the subscriptions. A late kick from another
      // game cannot tell which peers the two games have in common.
      const required = new Set(update.profileRooms);
      const changes: (void | Promise<void>)[] = [];
      for (const room of socket.rooms) {
        if (room.startsWith(USER_NOTIFICATION_ROOM_PREFIX) && !required.has(room)) {
          changes.push(socket.leave(room));
        }
      }
      if (required.size > 0) {
        changes.push(socket.join(update.profileRooms));
      }
      Promise.all(changes).catch(() => socket.disconnect(true));
    }
    if (update.mutedUntil !== undefined) {
      socket.mutedUntil = update.mutedUntil;
    }
  }
}
