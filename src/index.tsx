import { createRoot } from "react-dom/client";
import { App } from "./App";

// No <StrictMode>: it mounts effects twice in development, and the engine must boot only once.
createRoot(document.getElementById("root")!).render(<App />);
