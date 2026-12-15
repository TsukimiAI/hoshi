import { describe, expect, it } from "vitest";
import { parseMcpPidFile, psHasMcpOwner, reapMcpPids } from "./mcpReap";

describe("reapMcpPids", () => {
  it("只结束仍带着标记的进程组", async () => {
    const signals: Array<{ pid: number; signal: string }> = [];
    const seen = new Set<string>();
    await reapMcpPids("/tmp/mcp.pids", {
      readFile: () => JSON.stringify({ owner: "own-1", pids: [11, 22] }),
      readPs: async (pid) => (pid === 11 ? "HOSHI_MCP_OWNER=own-1 node" : "other"),
      signal: (pid, signal) => {
        signals.push({ pid, signal });
        if (signal === "SIGKILL") {
          seen.add(String(pid));
        }
      },
      unlink: () => undefined,
      sleep: async () => undefined
    });
    expect(signals).toEqual([
      { pid: 11, signal: "SIGTERM" },
      { pid: 11, signal: "SIGKILL" }
    ]);
  });

  it("核对标记", () => {
    expect(parseMcpPidFile("{\"owner\":\"a\",\"pids\":[4,0,-1]}")).toEqual({ owner: "a", pids: [4] });
    expect(parseMcpPidFile("nope")).toBeNull();
    expect(psHasMcpOwner("HOSHI_MCP_OWNER=a", "a")).toBe(true);
    expect(psHasMcpOwner("HOSHI_MCP_OWNER=a", "b")).toBe(false);
  });
});
