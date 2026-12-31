export function createConnectTransport() {
  return {
    kind: "lan-only",
    request() {
      const result = Promise.reject(new Error("Rooster TV Connect uses the local network."));
      result.abort = () => {};
      return result;
    }
  };
}
