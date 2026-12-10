export type WechatTodoFileKind = "today" | "all" | "journal";

export interface WechatExecResponse {
  ok: boolean;
  data?: unknown;
  error?: string;
}

export interface WechatTodoWriteRequest {
  file: WechatTodoFileKind;
  date?: string;
  content: string;
}

export type WechatTodoPriority = "high" | "normal" | "low";

export interface WechatTodoItem {
  id: string;
  title: string;
  due: string;
  priority: WechatTodoPriority;
  chat: string;
  source: string;
  done: boolean;
  /** 划掉的时间，已完成按这一天分组。 */
  doneAt?: number;
}

export interface WechatTodoMeta {
  lastSyncAt: number;
  lastError: string;
  count: number;
  sessionsFingerprint: string;
  fingerprint: string;
  /** 新消息提醒用的会话指纹，不含公众号。 */
  watchFingerprint: string;
}

export interface WechatWatchSession {
  chat: string;
  username: string;
  isGroup: boolean;
  unread: number;
  lastMessage: string;
  timestamp: number;
}

export interface WechatWatchResult {
  ok: boolean;
  error?: string;
  changed: boolean;
  fingerprint: string;
  sessions: WechatWatchSession[];
  unreadTotal: number;
}

export interface WechatSyncRequest {
  force?: boolean;
  knownSessionsFingerprint?: string;
  knownFingerprint?: string;
  /** 已经总结过的消息键，服务端从摘录里去掉。 */
  seenKeys?: string[];
  /** 列表里已有的待办标题，模型不要再输出。 */
  existingTitles?: string[];
}

export interface WechatSyncResult {
  ok: boolean;
  skipped?: boolean;
  reason?: "disabled" | "no_model" | "cli" | "parse" | "empty" | "busy";
  error?: string;
  summary?: string;
  todos?: WechatTodoItem[];
  fingerprint?: string;
  sessionsFingerprint?: string;
  written?: string;
  scanned?: { sessions: number; chats: number; messages: number };
  /** 这一窗里出现过的消息键。成功或没有新消息时回写，失败不回写。 */
  seenKeys?: string[];
}

export type WechatCheckStatus = "ok" | "warn" | "fail" | "skip";

export type WechatCheckId =
  | "cli"
  | "dbdir"
  | "running"
  | "version"
  | "signature"
  | "keys"
  | "query";

export type WechatCheckAction =
  | "install"
  | "detect"
  | "open"
  | "sign"
  | "init"
  | "terminal"
  | "chown";

export interface WechatCheck {
  id: WechatCheckId;
  label: string;
  status: WechatCheckStatus;
  detail: string;
  action?: WechatCheckAction;
}

export interface WechatDiagnostic {
  ready: boolean;
  checks: WechatCheck[];
  cliPath: string;
  dbDir: string;
  detectedDbDirs: string[];
  terminalCommand?: string;
  platform: string;
}
