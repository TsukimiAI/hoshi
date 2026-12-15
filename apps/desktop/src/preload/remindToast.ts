import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("hoshiRemind", {
  close: () => ipcRenderer.invoke("hoshi:remind-toast-close"),
  onPayload: (cb: (payload: { title: string; body: string }) => void) => {
    ipcRenderer.on("hoshi:remind-toast", (_event, payload: { title: string; body: string }) => {
      cb(payload);
    });
  }
});
