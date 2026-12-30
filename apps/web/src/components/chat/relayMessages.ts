import { createContext } from "react";

// Keep Relay's author and SwarmChat post rendering scoped to the embedded timeline.
export const RelayMessages = createContext<ReadonlyMap<string, string> | null>(null);
