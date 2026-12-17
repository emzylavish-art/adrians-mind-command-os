import { Component, type ErrorInfo, type ReactNode } from "react";

export class SurfaceErrorBoundary extends Component<{ children: ReactNode; name: string }, { failed: boolean; loadFailed: boolean }> {
  state = { failed: false, loadFailed: false };

  static getDerivedStateFromError(error: unknown) {
    const message = error instanceof Error ? error.message : "";
    return { failed: true, loadFailed: /failed to fetch dynamically imported module|importing a module script failed|loading chunk .+ failed/i.test(message) };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo) { /* Do not log workspace content or component props. */ }

  render() {
    if (!this.state.failed) return this.props.children;
    return <section role="alert" className="m-4 space-y-3 rounded-panel border border-danger p-4">
      <h2 className="font-semibold">{this.props.name} could not be displayed</h2>
      <p className="text-sm">{this.state.loadFailed ? "This page could not load part of the workspace. Reload to get the latest version. Saved workspace data was not cleared; export any unsaved text still visible before reloading." : "Saved workspace data was not cleared. Reopen this surface or reload to recover. Export any unsaved text still visible before reloading."}</p>
      {!this.state.loadFailed && <button type="button" className="min-h-11 rounded-panel border border-line px-3" onClick={() => this.setState({ failed: false, loadFailed: false })}>Try this surface again</button>}
      <button type="button" className="ml-2 min-h-11 rounded-panel border border-line px-3" onClick={() => window.location.reload()}>Reload saved workspace</button>
    </section>;
  }
}
