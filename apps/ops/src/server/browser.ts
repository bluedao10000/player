import { existsSync } from "node:fs";
import { chromium, type Browser } from "playwright-core";

let linuxBrowser: Promise<string> | undefined;

export async function resolveChromiumPath(): Promise<string> {
  let executablePath = process.env.CHROMIUM_PATH;
  if (!executablePath && process.platform === "linux" && process.arch === "x64") {
    linuxBrowser ??= import("@sparticuz/chromium").then(({ default: headless }) => headless.executablePath());
    executablePath = await linuxBrowser;
  }
  executablePath ||= [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome", "/usr/bin/chromium", chromium.executablePath(),
  ].find(existsSync);
  if (!executablePath) throw Error("请通过 CHROMIUM_PATH 指定 Chrome 或 Chromium 路径");
  return executablePath;
}

export async function launchBrowser(): Promise<Browser> {
  return chromium.launch({
    executablePath: await resolveChromiumPath(),
    headless: true,
    // Containers may restrict the user namespaces Chromium's sandbox requires.
    chromiumSandbox: false,
    args: ["--disable-dev-shm-usage"],
  });
}
