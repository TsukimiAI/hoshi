export type MemoryKind = "identity" | "preference" | "habit" | "agreement" | "other";
export type MemoryStatus = "active" | "superseded";
export type MemoryImportance = 0 | 0.5 | 1;
/** user：用户自身事实，所有角色可见；character：仅所属角色可见。 */
export type MemoryScope = "user" | "character";

export const MEMORY_KINDS: MemoryKind[] = [
  "identity",
  "preference",
  "habit",
  "agreement",
  "other"
];

export interface MemoryMeta {
  /** 摘录来源类型；目前仅知识库摘录会带 meta。 */
  source?: "knowledge";
  chunkId?: string;
  documentId?: string;
  documentTitle?: string;
  collectionId?: string;
}

export interface MemoryItem {
  id: string;
  text: string;
  kind: MemoryKind;
  topic: string;
  status: MemoryStatus;
  sourceSessionId: string | null;
  createdAt: string;
  updatedAt: string;
  ackedAt: string | null;
  importance: MemoryImportance;
  scope: MemoryScope;
  meta?: MemoryMeta | null;
}

export interface MemoryListResponse {
  memories: MemoryItem[];
}

export function isMemoryKind(value: unknown): value is MemoryKind {
  return typeof value === "string" && (MEMORY_KINDS as string[]).includes(value);
}

export function isMemoryImportance(value: unknown): value is MemoryImportance {
  return value === 0 || value === 0.5 || value === 1;
}

export function memoryAckBadge(ackedAt: string | null | undefined): string {
  return ackedAt ? "" : "未确认";
}
