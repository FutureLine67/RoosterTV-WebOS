import { NetworkResult } from "../../core/network/networkResult.js";

// The HTTP clients throw Error objects with a numeric status and a raw provider
// response body. Keep the status, never the response body or request URL.
export async function requestStreamResult(request) {
  try {
    return NetworkResult.success(await request());
  } catch (error) {
    return streamFailure(error);
  }
}

const messages = {
  sleepy: "The stream service is temporarily unavailable. Try again later.",
  nervous: "Cannot connect to the stream source. Check your connection and try again.",
  confused: "No streams found for this title.",
  dizzy: "Failed to load streams. Try again."
};

export function streamReaction(message, code) {
  if (code === 503 || message === messages.sleepy || /\bmaintenance\b|\bHTTP\s*503\b/i.test(message)) {
    return "sleepy";
  }
  if (code === 404 || code === 410 || /not[ _]found|no (?:streams|sources)\b/i.test(message)) {
    return "confused";
  }
  if (
    code === 408 || code === 504 ||
    /network|offline|connect|timed? ?out|unreachable|failed to fetch|load failed|ECONN|ENOTFOUND/i.test(message)
  ) return "nervous";
  return "dizzy";
}

export function streamFailure(error) {
  const status = Number(error?.status === "error" ? error.code : (error?.status ?? error?.code));
  const code = status >= 400 && status <= 599 && Number.isInteger(status) ? status : null;
  const message = String(typeof error === "string" ? error : error?.message || "").trim();
  const reaction = streamReaction(code ? "" : message, code);
  const safe = !code && message && message.length <= 180 &&
    !/[:/\\@?=&<>{}\r\n]|\b(?:bearer|authorization|token|password|secret|api[_ -]?key)\b|\w+\.\w+|[a-z\d_-]{32,}/i.test(message);
  return NetworkResult.error(safe ? message : messages[reaction], code);
}

// Preserve normal empty results and partial successes. Report a failed lookup
// only when no add-on returned a valid stream response and no other source won.
export function streamOutcomes() {
  let answered = false;
  let failure = null;
  return {
    record(result) {
      if (result.status === "success") {
        answered = true;
      } else if (!failure || result.code === 503) {
        failure = streamFailure(result);
      }
    },
    finish(data) {
      const result = NetworkResult.success(data);
      if (!data.length && !answered && failure) result.failure = failure;
      return result;
    }
  };
}
