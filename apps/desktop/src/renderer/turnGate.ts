type TurnSource = "chat" | "glance";

interface TurnGate {
  openTurn(source: TurnSource): number;
  isCurrent(token: number | null | undefined): boolean;
  cancelCurrent(): void;
  currentToken(): number | null;
  currentSource(): TurnSource | null;
}

function createTurnGate(): TurnGate {
  let seq = 0;
  let current: { token: number; source: TurnSource } | null = null;
  return {
    openTurn(source: TurnSource): number {
      seq += 1;
      current = { token: seq, source };
      return seq;
    },
    isCurrent(token: number | null | undefined): boolean {
      return token !== null && token !== undefined && current !== null && current.token === token;
    },
    cancelCurrent(): void {
      current = null;
    },
    currentToken(): number | null {
      return current?.token ?? null;
    },
    currentSource(): TurnSource | null {
      return current?.source ?? null;
    }
  };
}

(globalThis as unknown as { hoshiTurnGate: { createTurnGate: typeof createTurnGate } }).hoshiTurnGate = {
  createTurnGate
};
