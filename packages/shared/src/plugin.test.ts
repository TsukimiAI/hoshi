import { describe, expect, it } from "vitest";
import { parsePluginManifest, satisfiesHoshiVersion, validateToolArgs } from "./plugin";

function manifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    id: "demo",
    name: "示例",
    description: "desc",
    version: "1.0.0",
    entry: "dist/index.js",
    permissions: ["ui"],
    contributes: {
      tools: [{ id: "echo", description: "echo", parameters: { type: "object", properties: {} } }],
      ui: [{ id: "panel", slot: "workbench.rail", title: "示例", entry: "ui.html" }],
      events: ["chat.user_message"]
    },
    settings: [
      {
        key: "token",
        label: "密钥",
        type: "password",
        required: true
      },
      { key: "prefix", label: "前缀", type: "text", default: "hi" }
    ],
    ...overrides
  };
}

describe("parsePluginManifest", () => {
  it("解析 schemaVersion 1 清单并标记 secret", () => {
    const parsed = parsePluginManifest(manifest({ permissions: ["ui", "events"] }));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.manifest.id).toBe("demo");
    expect(parsed.manifest.contributes.tools[0]?.id).toBe("echo");
    expect(parsed.manifest.settings[0]).toMatchObject({ key: "token", required: true, secret: true });
  });

  it("拒绝旧协议与非法字段", () => {
    expect(parsePluginManifest({ id: "old", tool: {} }).ok).toBe(false);
    expect(parsePluginManifest(manifest({ schemaVersion: 2 })).ok).toBe(false);
    expect(parsePluginManifest(manifest({ id: "mcp_bad" })).ok).toBe(false);
    expect(parsePluginManifest(manifest({ permissions: [] })).ok).toBe(false);
    expect(parsePluginManifest(manifest({ entry: "../x.js" })).ok).toBe(false);
    expect(parsePluginManifest(manifest({ permissions: ["unknown"] })).ok).toBe(false);
  });

  it("工具名不得与内置冲突", () => {
    const parsed = parsePluginManifest(
      manifest({
        id: "canvas_x",
        permissions: ["ui"],
        contributes: {
          tools: [{ id: "run", description: "run", parameters: { type: "object", properties: {} } }]
        }
      })
    );
    expect(parsed.ok).toBe(false);
  });

  it("ui/events 权限与声明一致", () => {
    expect(parsePluginManifest(manifest({ permissions: ["events"] })).ok).toBe(false);
    expect(
      parsePluginManifest(
        manifest({
          permissions: ["ui"],
          contributes: {
            ui: [],
            events: ["chat.user_message"]
          }
        })
      ).ok
    ).toBe(false);
  });
});

describe("satisfiesHoshiVersion", () => {
  it("支持常见 semver 范围", () => {
    expect(satisfiesHoshiVersion(undefined, "1.0.0")).toBe(true);
    expect(satisfiesHoshiVersion("^1.2.0", "1.5.0")).toBe(true);
    expect(satisfiesHoshiVersion("^1.2.0", "2.0.0")).toBe(false);
    expect(satisfiesHoshiVersion(">=1.0.0 <2.0.0", "1.9.9")).toBe(true);
    expect(satisfiesHoshiVersion("~0.2.1", "0.2.9")).toBe(true);
    expect(satisfiesHoshiVersion("invalid", "1.0.0")).toBe(false);
  });
});

describe("validateToolArgs", () => {
  const schema = {
    type: "object",
    properties: {
      text: { type: "string" },
      mode: { type: "string", enum: ["a", "b"] },
      nested: { type: "object", properties: { n: { type: "integer" } }, required: ["n"] }
    },
    required: ["text"],
    additionalProperties: false
  };

  it("必填与类型校验", () => {
    expect(validateToolArgs(schema, { text: "x" }).ok).toBe(true);
    expect(validateToolArgs(schema, {}).ok).toBe(false);
    expect(validateToolArgs(schema, { text: 1 }).ok).toBe(false);
    expect(validateToolArgs(schema, { text: "x", mode: "c" }).ok).toBe(false);
    expect(validateToolArgs(schema, { text: "x", extra: true }).ok).toBe(false);
    expect(validateToolArgs(schema, { text: "x", nested: {} }).ok).toBe(false);
    expect(validateToolArgs(schema, { text: "x", nested: { n: 1 } }).ok).toBe(true);
  });
});
