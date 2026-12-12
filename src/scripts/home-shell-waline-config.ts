import { normalizeWalineServerURL } from "../utils/waline-url";

let configuredServerURL: Promise<string> | undefined;

export function resetConfiguredWalineServerURLForTests() {
  configuredServerURL = undefined;
}

export function getConfiguredWalineServerURL() {
  if (configuredServerURL) {
    return configuredServerURL;
  }

  const request: Promise<string> = (async () => {
    const response = await fetch("/api/waline-config.json", {
      credentials: "same-origin",
    });
    if (!response.ok) {
      throw new Error(`Waline config request failed (${response.status}).`);
    }

    const payload = (await response.json()) as { serverURL?: unknown } | null;
    if (!payload || typeof payload.serverURL !== "string") {
      throw new Error("Invalid Waline config payload.");
    }

    return normalizeWalineServerURL(payload.serverURL);
  })().catch(() => {
    if (configuredServerURL === request) {
      configuredServerURL = undefined;
    }
    return "";
  });

  configuredServerURL = request;
  return request;
}
