import type { ClientIdentity } from "@earendil-works/pi-ai";

/** Preserve pi-ai's detailed User-Agent without the default first-party client suffix or attribution. */
export const DESKTOP_AGENT_IDENTITY: ClientIdentity = { attribution: null, client: "" };
