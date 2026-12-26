import { isIP } from "node:net";

function normalizeIp(value) {
  if (typeof value !== "string") {
    return null;
  }

  const candidate = value.trim().replace(/^\[|\]$/g, "");
  if (candidate.toLowerCase().startsWith("::ffff:")) {
    const mappedIpv4 = candidate.slice(7);
    return isIP(mappedIpv4) === 4 ? mappedIpv4 : null;
  }

  return isIP(candidate) ? candidate : null;
}

export function getClientIp(request, { trustRenderProxy = process.env.RENDER === "true" } = {}) {
  const socketIp = normalizeIp(request.socket?.remoteAddress);
  if (!trustRenderProxy) {
    return socketIp ?? "unknown";
  }

  const forwardedHeader = request.headers?.["x-forwarded-for"];
  const forwardedValues = Array.isArray(forwardedHeader)
    ? forwardedHeader
    : typeof forwardedHeader === "string"
      ? [forwardedHeader]
      : [];
  const chain = forwardedValues.join(",").split(",");

  // Render appends the client address at the end; earlier values may be caller-supplied.
  const forwardedClientIp = normalizeIp(chain.at(-1));
  return forwardedClientIp ?? socketIp ?? "unknown";
}
