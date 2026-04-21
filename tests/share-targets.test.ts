import assert from "node:assert/strict";
import test from "node:test";
import { detectShareTargetsWith } from "../src/shared/share-targets.js";

function ipv4Info(address: string, internal: boolean) {
  return {
    address,
    family: "IPv4" as const,
    internal,
    netmask: "255.255.255.0",
    mac: "00:00:00:00:00:00",
    cidr: `${address}/24`,
  };
}

test("detectShareTargetsWith includes localhost, .local, LAN, and Tailscale URLs", async () => {
  const result = await detectShareTargetsWith(
    "http://localhost:3000",
    "abc123",
    {
      hostname: () => "sebs-air",
      networkInterfaces: () => ({
        lo0: [ipv4Info("127.0.0.1", true)],
        en0: [ipv4Info("192.168.1.25", false)],
        tailscale0: [ipv4Info("100.88.77.66", false)],
      }) as unknown as ReturnType<typeof import("node:os").networkInterfaces>,
      tailscaleIps: async () => ["100.88.77.66"],
    },
  );

  assert.deepEqual(
    result.targets.map((target) => target.url),
    [
      "http://localhost:3000/?session_id=abc123",
      "http://sebs-air.local:3000/?session_id=abc123",
      "http://192.168.1.25:3000/?session_id=abc123",
      "http://100.88.77.66:3000/?session_id=abc123",
    ],
  );
  assert.match(result.warning ?? "", /0\.0\.0\.0/);
});

test("detectShareTargetsWith avoids duplicate URLs when the current URL is already LAN-reachable", async () => {
  const result = await detectShareTargetsWith(
    "http://192.168.1.25:3000",
    "xyz789",
    {
      hostname: () => "sebs-air",
      networkInterfaces: () => ({
        en0: [ipv4Info("192.168.1.25", false)],
      }) as unknown as ReturnType<typeof import("node:os").networkInterfaces>,
      tailscaleIps: async () => [],
    },
  );

  assert.deepEqual(
    result.targets.map((target) => target.url),
    [
      "http://192.168.1.25:3000/?session_id=xyz789",
      "http://sebs-air.local:3000/?session_id=xyz789",
    ],
  );
  assert.equal(result.warning, undefined);
});
