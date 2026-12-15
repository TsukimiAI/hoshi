import { protocol } from "electron";

protocol.registerSchemesAsPrivileged([
  {
    scheme: "hoshi-plugin",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true
    }
  }
]);
