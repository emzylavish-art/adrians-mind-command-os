import { createFileRoute } from "@tanstack/react-router";
import { CommandApp } from "@/components/mind/command-app";

/** Stable deep-link alias for the existing first-class Chat experience at /. */
export const Route = createFileRoute("/chat")({
  component: ChatRoute,
});

function ChatRoute() {
  return &lt;CommandApp /&gt;;
}
