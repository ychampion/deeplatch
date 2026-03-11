import React from "react";
import { render } from "ink";
import { DeepLatchClient } from "../../api/client.js";
import { App } from "./App.js";

export async function startRepl(): Promise<void> {
  const instance = render(<App client={new DeepLatchClient()} />, {
    stdout: process.stdout,
    stdin: process.stdin,
    stderr: process.stderr,
    exitOnCtrlC: false,
    patchConsole: false,
  });

  await instance.waitUntilExit();
}
