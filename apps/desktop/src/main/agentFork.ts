import { utilityProcess, type UtilityProcess } from "electron";
import { join } from "node:path";
import { createAgentHost, type AgentHost, type AgentStartConfig, type AgentTransport } from "./agentHost";

function wrap(child: UtilityProcess): AgentTransport {
  return {
    post: (message) => {
      child.postMessage(message);
    },
    onMessage: (handler) => {
      child.on("message", handler);
    },
    onExit: (handler) => {
      child.on("exit", () => handler());
    },
    kill: () => {
      child.kill();
    }
  };
}

export function createForkedAgentHost(input: {
  config: AgentStartConfig;
  hostCall: (method: string, args: unknown) => Promise<unknown>;
  onPublished: (url: string, token: string) => void;
  beforeOpen?: () => Promise<void>;
}): AgentHost {
  return createAgentHost({
    ...input,
    open: () => {
      const child = utilityProcess.fork(join(__dirname, "agentProcess.js"), [], {
        stdio: "inherit",
        serviceName: "hoshi-agent"
      });
      return wrap(child);
    }
  });
}
