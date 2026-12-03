// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

// One command for theme work: the mock backend (sample data) + the NMS UI with hot reload on port 3005 of every
// interface (0.0.0.0). The mock backend itself stays on 127.0.0.1: only the UI proxies to it.
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const env = { ...process.env, TOSSI_MOCK: "1" };
const kids = [
  spawn(process.execPath, [join(root, "mock", "server.mjs")], { stdio: "inherit", env }),
  spawn(process.platform === "win32" ? "npx.cmd" : "npx", ["next", "dev", "-H", "0.0.0.0", "-p", process.env.PORT || "3005"],
        { stdio: "inherit", env, cwd: root, shell: process.platform === "win32" }),
];
const stop = () => { for (const k of kids) k.kill(); process.exit(0); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
for (const k of kids) k.on("exit", (code) => { if (code) stop(); });
