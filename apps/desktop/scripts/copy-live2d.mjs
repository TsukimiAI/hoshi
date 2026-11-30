import { cpSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const dest = join(root, "dist", "renderer");
mkdirSync(dest, { recursive: true });

function vendor(parts) {
  const local = join(root, "node_modules", ...parts);
  if (existsSync(local)) {
    return local;
  }
  const hoisted = join(root, "..", "..", "node_modules", ...parts);
  if (existsSync(hoisted)) {
    return hoisted;
  }
  throw new Error(`缺少 ${parts.join("/")}`);
}

cpSync(vendor(["pixi.js", "dist", "pixi.min.js"]), join(dest, "pixi.min.js"));
cpSync(
  vendor(["pixi-live2d-display-lipsyncpatch", "dist", "cubism4.min.js"]),
  join(dest, "live2d-display.min.js")
);

const core = join(root, "vendor", "live2d", "live2dcubismcore.min.js");
if (existsSync(core)) {
  cpSync(core, join(dest, "live2dcubismcore.min.js"));
}
