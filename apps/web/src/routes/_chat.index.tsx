import { createFileRoute } from "@tanstack/react-router";

// The chat layout keeps Home mounted across Settings and Usage.
export const Route = createFileRoute("/_chat/")({});
