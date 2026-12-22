import { lookup } from "node:dns/promises";
import type { LookupAddress, LookupAllOptions } from "node:dns";
import { classifyIpLiteral, isCloudMetadataAddress, isCloudMetadataHost } from "@pi-desktop/shared";
import { Agent, fetch as directFetch } from "undici";

function isIntranetAddress(address: string): boolean {
  if (isCloudMetadataAddress(address)) return false;
  const kind = classifyIpLiteral(address);
  return kind === "private" || kind === "loopback" || kind === "ula" || kind === "cgnat";
}

export async function resolveIntranetCompletionEndpoint(
  baseUrl: string | undefined,
  resolve: (hostname: string, options: LookupAllOptions) => Promise<LookupAddress[]> = lookup,
) {
  if (!baseUrl) return null;
  try {
    const url = new URL(baseUrl);
    const hostname = url.hostname.replace(/^\[|\]$/g, "");
    if (
      (url.protocol !== "https:" && url.protocol !== "http:") ||
      url.username || url.password || isCloudMetadataHost(hostname)
    ) return null;
    const addresses = await resolve(hostname, { all: true });
    if (!addresses.length || addresses.some(({ address }) => !isIntranetAddress(address))) return null;
    return { origin: url.origin, addresses };
  } catch {
    return null;
  }
}

export function intranetCompletionTransport(
  endpoint: NonNullable<Awaited<ReturnType<typeof resolveIntranetCompletionEndpoint>>>,
) {
  const dispatcher = new Agent({
    connect: {
      lookup: (_hostname, options, callback) => {
        const addresses = options.family
          ? endpoint.addresses.filter((entry) => entry.family === options.family)
          : endpoint.addresses;
        const first = addresses[0];
        if (!first) callback(new Error("No approved intranet address in the requested address family."), "");
        else if (options.all) callback(null, addresses);
        else callback(null, first.address, first.family);
      },
    },
  });
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const target = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    if (target.origin !== endpoint.origin || target.username || target.password) {
      throw new Error("Enhancement completions must stay on the configured intranet endpoint.");
    }
    return await directFetch(input as Parameters<typeof directFetch>[0], {
      ...init as Parameters<typeof directFetch>[1],
      redirect: "error",
      dispatcher,
    }) as unknown as Response;
  };
  return { fetch, dispose: () => dispatcher.destroy() };
}
