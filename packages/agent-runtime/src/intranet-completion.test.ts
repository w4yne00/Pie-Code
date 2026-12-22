import { createServer } from "node:http";
import type { LookupAddress } from "node:dns";
import { describe, expect, it } from "vitest";
import { intranetCompletionTransport, resolveIntranetCompletionEndpoint } from "./intranet-completion.js";

describe("intranet completion transport", () => {
  it("admits a configured intranet name and rejects public, mixed and missing endpoints", async () => {
    const dns = (addresses: LookupAddress[]) => async () => addresses;
    const privateAddress = { address: "10.23.0.2", family: 4 };
    const publicAddress = { address: "8.8.8.8", family: 4 };
    await expect(resolveIntranetCompletionEndpoint("https://chat.corp.test/v1", dns([privateAddress])))
      .resolves.toEqual({ origin: "https://chat.corp.test", addresses: [privateAddress] });
    await expect(resolveIntranetCompletionEndpoint("https://chat.corp.test", dns([publicAddress])))
      .resolves.toBeNull();
    await expect(resolveIntranetCompletionEndpoint("https://chat.corp.test", dns([privateAddress, publicAddress])))
      .resolves.toBeNull();
    await expect(resolveIntranetCompletionEndpoint(undefined)).resolves.toBeNull();
    await expect(resolveIntranetCompletionEndpoint("http://169.254.169.254", dns([privateAddress])))
      .resolves.toBeNull();
  });

  it("connects to the approved address using the configured origin and disallows redirects", async () => {
    const requested: string[] = [];
    const server = createServer((request, response) => {
      requested.push(request.url ?? "");
      if (request.url === "/redirect") {
        response.writeHead(307, { Location: "/final" }).end();
      } else {
        response.end(request.headers.host);
      }
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a listening TCP fixture.");
    const origin = `http://chat.corp.test:${address.port}`;
    const transport = intranetCompletionTransport({
      origin, addresses: [{ address: "127.0.0.1", family: 4 }],
    });
    try {
      const result = await transport.fetch(`${origin}/completion`);
      await expect(result.text()).resolves.toBe(`chat.corp.test:${address.port}`);
      await expect(transport.fetch(`${origin}/redirect`, { redirect: "follow" })).rejects.toThrow();
      await expect(transport.fetch(`http://127.0.0.1:${address.port}/other`)).rejects.toThrow();
      expect(requested).toEqual(["/completion", "/redirect"]);
    } finally {
      await transport.dispose();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
