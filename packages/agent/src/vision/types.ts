export interface VisionImage {
  mime: string;
  data: string;
}

/** image：老师发来的图；screen：桌面截图，多数时候没有角色。 */
export type VisionMode = "image" | "screen";

/** 结构化外观：联网反查靠这些词验收，比自由文本描述稳定。 */
export interface VisionAttrs {
  hairColor: string;
  eyeColor: string;
  hairStyle: string;
  headwear: string;
  outfit: string;
  accessories: string;
}

export const EMPTY_ATTRS: VisionAttrs = {
  hairColor: "",
  eyeColor: "",
  hairStyle: "",
  headwear: "",
  outfit: "",
  accessories: ""
};

export interface VisionIdentifyResult {
  desc: string;
  /** 图里能读到的文字/界面要点。 */
  text: string;
  name: string;
  work: string;
  /** 同作品里无法完全排除的另一个角色；有值说明结论可能串角色。 */
  alt: string;
  confidence: number;
  attrs: VisionAttrs;
  /** anime：动漫/游戏角色，值得联网反查；other：别把私照发给搜索提供方。 */
  kind: "anime" | "other";
}

export interface VisionNoteResult {
  note: string;
  /** 0～1；没能给出 JSON 时为 0。 */
  confidence: number;
  /** 结论偏薄时把原图也交给主模型，让它自己看。 */
  keepImage: boolean;
  /** 名字是否经联网资料核对过。 */
  verified: boolean;
  /** 结论里是否给出了角色名。 */
  hasIdentity: boolean;
}

export const EMPTY_VISION_NOTE: VisionNoteResult = {
  note: "",
  confidence: 0,
  keepImage: true,
  verified: false,
  hasIdentity: false
};

export interface VisionLookInput {
  images: VisionImage[];
  target?: VisionMode;
  question: string;
  /** 本轮要回答的问题：只取尾部，用于决定画面哪部分重要。 */
  focus?: string;
  sessionId?: string;
  signal?: AbortSignal;
}

export interface VisionDescribeInput {
  images: VisionImage[];
  target?: VisionMode;
  focus?: string;
  sessionId?: string;
  signal?: AbortSignal;
}

/** 唯一视觉入口；没有配置识图模型时 available 为 false。 */
export interface VisionPort {
  available(): boolean;
  look(input: VisionLookInput): Promise<{ ok: boolean; text: string }>;
  describe(input: VisionDescribeInput): Promise<VisionNoteResult>;
}
