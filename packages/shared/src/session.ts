import type { ChatMessageRole, LlmUsage } from "./sse";
import type { Emotion } from "./emotion";

export const DEFAULT_SESSION_TITLE = "新会话";
export const SESSION_TITLE_MAX_LEN = 48;

export function sessionTitleFromUserMessage(message: string): string {
  return message.replace(/\s+/g, " ").trim().slice(0, SESSION_TITLE_MAX_LEN);
}

export type SessionKind = "chat" | "desk";

/** character：只看当前角色；all：全部角色（只读）。 */
export type SessionListScope = "character" | "all";

export interface SessionItem {
  id: string;
  title: string;
  kind: SessionKind;
  characterId: string;
  createdAt: string;
  updatedAt: string;
  lastMessageAt: string | null;
  summaryVersion: number;
}

export interface SessionMessage {
  id: string;
  sessionId: string;
  role: ChatMessageRole;
  content: string;
  emotion: Emotion | null;
  createdAt: string;
  tokenEstimate: number;
  imageCount: number;
  intervalId?: string | null;
  usage?: LlmUsage;
}

export interface SessionListResponse {
  sessions: SessionItem[];
}

export interface SessionMessagesResponse {
  session: SessionItem;
  messages: SessionMessage[];
  /** true = 属于其它角色的历史会话，只读。 */
  readonly: boolean;
}

export interface CompactSessionResult {
  ok: boolean;
  reason?: "session_not_found" | "too_short" | "version_conflict";
  beforeCount: number;
  afterCount: number;
  summaryVersion: number;
}

export type UsagePurpose =
  | "chat"
  | "tool"
  | "compact"
  | "extract"
  | "asr"
  | "embed"
  | "vision"
  | "expression";

export const USAGE_PURPOSES: UsagePurpose[] = [
  "chat",
  "tool",
  "compact",
  "extract",
  "asr",
  "embed",
  "vision",
  "expression"
];

export interface UsageTotals {
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  totalTokens: number;
  turns: number;
}

export interface SessionUsageItem {
  sessionId: string;
  title: string;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  totalTokens: number;
  turns: number;
}

export interface UsageSummaryResponse {
  all: UsageTotals;
  today: UsageTotals;
  byPurpose: Record<UsagePurpose, { all: UsageTotals; today: UsageTotals }>;
  sessions: SessionUsageItem[];
}
