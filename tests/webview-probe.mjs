export function isCanopyPage(url) {
  if (typeof url !== "string") return false;
  try {
    const page = new URL(url);
    return (
      (page.protocol === "http:" || page.protocol === "https:") &&
      page.host === "tauri.localhost"
    );
  } catch {
    return false;
  }
}

export async function probeWebView(port, request = fetch, timeoutMs = 1500) {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const response = await request(`http://127.0.0.1:${port}/json/list`, {
      signal,
      redirect: "manual",
    });
    if (!response.ok) {
      await response.body?.cancel();
      return "http-error";
    }
    const targets = await response.json();
    if (!Array.isArray(targets)) return "invalid-response";
    if (!targets.length) return "no-target";
    if (
      !targets.every(
        (t) => typeof t?.type === "string" && typeof t.url === "string",
      )
    )
      return "invalid-response";
    return targets.some((t) => t.type === "page" && isCanopyPage(t.url))
      ? "ready"
      : "other-target";
  } catch (error) {
    if (
      signal.aborted ||
      error?.name === "TimeoutError" ||
      error?.name === "AbortError" ||
      ["ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT"].includes(
        error?.cause?.code ?? error?.code,
      )
    )
      return "timeout";
    if (error?.cause?.code === "ECONNREFUSED" || error?.code === "ECONNREFUSED")
      return "refused";
    return error instanceof SyntaxError ? "invalid-json" : "transport-error";
  }
}
