import { execFile } from "node:child_process";
import { hostname as osHostname, networkInterfaces as osNetworkInterfaces } from "node:os";
import { promisify } from "node:util";
import { buildSessionShareUrl, normalizeServerUrl } from "./urls.js";

const execFileAsync = promisify(execFile);

export interface ShareTarget {
  label: string;
  url: string;
}

export interface ShareTargetsResult {
  targets: ShareTarget[];
  warning?: string;
}

interface DetectionDeps {
  hostname(): string;
  networkInterfaces(): ReturnType<typeof osNetworkInterfaces>;
  tailscaleIps(): Promise<string[]>;
}

function defaultDeps(): DetectionDeps {
  return {
    hostname: osHostname,
    networkInterfaces: osNetworkInterfaces,
    tailscaleIps: detectTailscaleIpsFromCli,
  };
}

function isLoopbackHost(host: string): boolean {
  return host === "localhost" || host === "::1" || host.startsWith("127.");
}

function isTailscaleIp(ip: string): boolean {
  const [firstOctet, secondOctet] = ip
    .split(".")
    .map((part) => Number.parseInt(part ?? "", 10));

  return (
    firstOctet === 100 &&
    Number.isInteger(secondOctet) &&
    (secondOctet ?? -1) >= 64 &&
    (secondOctet ?? -1) <= 127
  );
}

function buildOrigin(protocol: string, host: string, port: string): string {
  const url = new URL(`${protocol}//${host}`);
  if (port) {
    url.port = port;
  }

  return url.toString();
}

async function detectTailscaleIpsFromCli(): Promise<string[]> {
  try {
    const { stdout } = await execFileAsync("tailscale", ["ip", "-4"], {
      timeout: 1_500,
    });

    return stdout
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  } catch {
    return [];
  }
}

function sortedUnique(values: Iterable<string>): string[] {
  return [...new Set([...values].filter((value) => value.trim().length > 0))].sort();
}

export async function detectShareTargets(
  serverUrl: string,
  sessionId: string,
): Promise<ShareTargetsResult> {
  return detectShareTargetsWith(serverUrl, sessionId, defaultDeps());
}

export async function detectShareTargetsWith(
  serverUrl: string,
  sessionId: string,
  deps: DetectionDeps,
): Promise<ShareTargetsResult> {
  const normalized = new URL(normalizeServerUrl(serverUrl));
  const targets = new Map<string, ShareTarget>();
  const port = normalized.port;
  const shortHostname = deps.hostname().split(".")[0]?.trim() ?? "";

  const addTarget = (label: string, baseUrl: string): void => {
    const url = buildSessionShareUrl(baseUrl, sessionId);
    if (!targets.has(url)) {
      targets.set(url, { label, url });
    }
  };

  addTarget(
    isLoopbackHost(normalized.hostname) ? "This machine" : "Current",
    normalized.toString(),
  );

  if (shortHostname.length > 0) {
    addTarget(
      "Local .local",
      buildOrigin(normalized.protocol, `${shortHostname}.local`, port),
    );
  }

  const lanIps = new Set<string>();
  const tailscaleIps = new Set<string>();
  for (const [interfaceName, entries] of Object.entries(deps.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.internal || entry.family !== "IPv4") {
        continue;
      }

      if (
        interfaceName.toLowerCase().includes("tailscale") ||
        isTailscaleIp(entry.address)
      ) {
        tailscaleIps.add(entry.address);
      } else {
        lanIps.add(entry.address);
      }
    }
  }

  for (const ip of sortedUnique(lanIps).slice(0, 2)) {
    addTarget("LAN", buildOrigin(normalized.protocol, ip, port));
  }

  for (const ip of await deps.tailscaleIps()) {
    tailscaleIps.add(ip);
  }

  for (const ip of sortedUnique(tailscaleIps).slice(0, 2)) {
    addTarget("Tailscale", buildOrigin(normalized.protocol, ip, port));
  }

  return {
    targets: [...targets.values()],
    warning:
      isLoopbackHost(normalized.hostname) && targets.size > 1
        ? "Remote peers will only reach LAN or Tailscale URLs if the relay was started on 0.0.0.0 or another reachable host."
        : undefined,
  };
}
