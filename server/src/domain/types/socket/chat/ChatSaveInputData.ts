import { ChatSystemEntry } from "domain/types/dto/game/chat/ChatSystemEntry";

export type ChatSaveInputData = {
  user: number;
  gameId: string;
  gameCreatedAt: Date;
  message: string;
} & ({ socketId: string; system?: never } | { socketId?: never; system: ChatSystemEntry });
