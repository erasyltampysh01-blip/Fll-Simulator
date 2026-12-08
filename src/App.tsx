import { useEffect, useRef, useState } from "react";
import { start } from "./main";

type Status = { kind: "loading" } | { kind: "ready" } | { kind: "error"; message: string };

/**
 * React shell of the simulator. It renders the page layout; the three.js /
 * Rapier engine (`start` in main.ts) then mounts into these elements by id.
 * The engine adds its own panels inside #topbar, #stage etc., so this
 * component renders that structure once and only updates the loading overlay.
 */
export function App() {
  const [status, setStatus] = useState<Status>({ kind: "loading" });
  const started = useRef(false);

  useEffect(() => {
    // The engine owns a WebGL context and a global animation loop: boot it exactly once.
    if (started.current) return;
    started.current = true;
    start()
      .then(() => setStatus({ kind: "ready" }))
      .catch((err: unknown) => {
        console.error(err);
        setStatus({ kind: "error", message: err instanceof Error ? err.message : String(err) });
      });
  }, []);

  return (
    <div id="app">
      <header id="topbar"></header>
      <main id="stage">
        <canvas id="scene"></canvas>
        <div id="telemetry"></div>
        <div id="hint"></div>
        <LoadingOverlay status={status} />
      </main>
    </div>
  );
}

function LoadingOverlay({ status }: { status: Status }) {
  return (
    <div id="loading" className={status.kind === "ready" ? "hidden" : undefined}>
      {status.kind === "error" ? `Ошибка загрузки: ${status.message}` : <div className="spinner"></div>}
    </div>
  );
}
