export interface GameRedisHashDTO {
  id: string;
  createdBy: string;
  title: string;
  createdAt: string; // Stored as timestamp string
  isPrivate: string; // '0' | '1'
  ageRestriction: string;
  players: string; // JSON string of Player[]
  /** Admission hint for host-only commands. Handlers recheck the roster under the lock. */
  activeShowmanId?: string;
  maxPlayers: string;
  startedAt: string; // Empty string if null
  finishedAt: string; // Empty string if null
  roundIndex: string; // JSON string of RoundIndexEntry[]
  roundsCount: string;
  questionsCount: string;
  /** Server-only player roster captured when media playback was selected. */
  mediaEligiblePlayerIds?: string;
  gameState: string; // JSON string of GameStateDTO
  settings: string; // JSON string of GameSettingsDTO
}
