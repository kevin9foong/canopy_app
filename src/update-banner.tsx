import { useEffect, useRef, useState } from "react";
import type { SessionManager } from "./client";
import {
  loadSkipped,
  offer,
  saveSkipped,
  skippedKey,
  type UpdateBanner,
} from "./update-offer";
import "./update-banner.css";

const none: UpdateBanner = { kind: "none" };
const interval = 6 * 60 * 60 * 1000;

/** Looks for a release when the window opens and every six hours. */
export function useUpdate(update: SessionManager["update"]) {
  const [banner, setBanner] = useState<UpdateBanner>(none);
  const later = useRef<string | null>(null);
  useEffect(() => {
    if (!update) return;
    let live = true;
    const look = () =>
      void update.check().then(
        (found) => {
          if (!live) return;
          // An install, or its failure, stays until the person acts.
          setBanner((current) =>
            current.kind === "installing" || current.kind === "failed"
              ? current
              : offer(found, loadSkipped(), later.current),
          );
        },
        // Being offline is not worth a message.
        () => {},
      );
    // A version skipped in another window is skipped here too.
    const skipped = (event: StorageEvent) => {
      if (event.key !== skippedKey) return;
      setBanner((current) =>
        current.kind === "available" && current.version === loadSkipped()
          ? none
          : current,
      );
    };
    look();
    const timer = setInterval(look, interval);
    addEventListener("storage", skipped);
    return () => {
      live = false;
      clearInterval(timer);
      removeEventListener("storage", skipped);
    };
  }, [update]);
  return {
    banner,
    install(version: string) {
      setBanner({ kind: "installing", version });
      // On success the app restarts, so only a failure comes back.
      void update
        ?.install()
        .catch((reason) =>
          setBanner({ kind: "failed", version, message: String(reason) }),
        );
    },
    later(version: string) {
      later.current = version;
      setBanner(none);
    },
    skip(version: string) {
      saveSkipped(version);
      setBanner(none);
    },
  };
}

export function UpdateNotice({
  banner,
  install,
  later,
  skip,
  done,
}: ReturnType<typeof useUpdate> & {
  /** The banner closed. Focus goes back to the terminal. */
  done: () => void;
}) {
  if (banner.kind === "none") return null;
  const { version } = banner;
  const close = (action: (version: string) => void) => () => {
    action(version);
    done();
  };
  return (
    <section className="update-banner" aria-label="Update">
      {banner.kind === "available" && (
        <>
          <p role="status">
            Canopy {version} is available. Updating restarts Canopy and ends
            running commands.
          </p>
          <button className="primary" onClick={() => install(version)}>
            Update and restart
          </button>
          <button onClick={close(later)}>Later</button>
          <button onClick={close(skip)}>Skip this version</button>
        </>
      )}
      {banner.kind === "installing" && (
        <p role="status">
          Installing Canopy {version}. Canopy restarts when it finishes.
        </p>
      )}
      {banner.kind === "failed" && (
        <>
          <p role="alert">
            Could not update to Canopy {version}. {banner.message}
          </p>
          <button className="primary" onClick={() => install(version)}>
            Try again
          </button>
          <button onClick={close(later)}>Later</button>
        </>
      )}
    </section>
  );
}
