// Only retain fixed categories and numeric OS codes. Never persist command text.
export function createSamples(
  append: (
    file: string,
    data: { utc: string; bytes: number; cpuSeconds: number },
  ) => void,
  now = () => new Date().toISOString(),
) {
  let count = 0,
    peakBytes = 0,
    previous = 0;
  const sampleErrors: { utc: string; stage: string; code: number | null }[] =
    [];
  const times: number[] = [];
  return {
    record(
      row: {
        kind?: string;
        utcMs?: number;
        code?: number;
        stage?: string;
        bytes?: number;
        cpuTicks?: number;
      } | null,
    ) {
      const utc =
        Number.isSafeInteger(row?.utcMs) &&
        row!.utcMs! >= 0 &&
        row!.utcMs! <= 8640000000000000
          ? new Date(row!.utcMs!).toISOString()
          : now();
      const fail = (stage: string, code: number | null = null) =>
        sampleErrors.push({ utc, stage, code });
      if (
        row?.kind === "resourceError" &&
        ["memory", "cpu"].includes(row.stage!)
      ) {
        const code = row.code!;
        fail(
          row.stage!,
          Number.isInteger(code) && code >= 0 && code <= 0xffffffff
            ? code
            : null,
        );
        return;
      }
      const { bytes, cpuTicks } = (row ?? {}) as {
        bytes: number;
        cpuTicks: number;
      };
      if (
        row?.kind !== "resource" ||
        !Number.isSafeInteger(bytes) ||
        bytes <= 0 ||
        !Number.isSafeInteger(cpuTicks) ||
        cpuTicks < previous
      ) {
        fail("parse");
        return;
      }
      try {
        append("resources.jsonl", { utc, bytes, cpuSeconds: cpuTicks / 1e7 });
      } catch {
        fail("write");
        return;
      }
      times.push(Date.parse(utc));
      previous = cpuTicks;
      count++;
      peakBytes = Math.max(peakBytes, bytes);
    },
    covers(started: string, finished: string) {
      const start = Date.parse(started);
      const end = Date.parse(finished);
      return (
        count > 0 &&
        times[0] >= start &&
        times[0] - start <= 120000 &&
        times.every(
          (t, i) => i === 0 || (t > times[i - 1] && t - times[i - 1] <= 120000),
        ) &&
        end >= times.at(-1)! &&
        end - times.at(-1)! <= 120000
      );
    },
    summary() {
      return {
        count,
        peakBytes,
        failures: sampleErrors.length,
        sampleErrors: [...sampleErrors],
      };
    },
  };
}
