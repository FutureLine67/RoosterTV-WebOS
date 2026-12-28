// Live streams use the edge HLS proxy. It keeps provider URLs and credentials
// out of the page and sends provider requests from the server.
export function liveHlsProxyUrl(apiOrigin, ticket) {
  const base = String(apiOrigin || "").replace(/\/+$/, "");
  if (!base) throw new Error("Live TV API origin is not configured.");
  if (!ticket) throw new Error("The stream ticket is missing.");
  return `${base}/api/livetv/hls?ticket=${encodeURIComponent(ticket)}`;
}
