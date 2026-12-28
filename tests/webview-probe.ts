type RequestError = NodeJS.ErrnoException & { cause?: NodeJS.ErrnoException };
export function isCanopyPage(url: string) {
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

export async function probeWebView(
  port: number,
  request: (url: string, options: RequestInit) => Promise<Response> = fetch,
  timeoutMs = 1500,
) {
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
      (error as RequestError)?.name === "TimeoutError" ||
      (error as RequestError)?.name === "AbortError" ||
      ["ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT"].includes(
        (error as RequestError)?.cause?.code ?? (error as RequestError)?.code!,
      )
    )
      return "timeout";
    if (
      (error as RequestError)?.cause?.code === "ECONNREFUSED" ||
      (error as RequestError)?.code === "ECONNREFUSED"
    )
      return "refused";
    return error instanceof SyntaxError ? "invalid-json" : "transport-error";
  }
}
