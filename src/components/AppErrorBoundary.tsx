import React from "react";

interface AppErrorBoundaryState {
  error: Error | null;
}

export class AppErrorBoundary extends React.Component<
  React.PropsWithChildren,
  AppErrorBoundaryState
> {
  state: AppErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): AppErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error("Orbital Laboratory render failure", error, info);
  }

  private reload = () => {
    window.location.reload();
  };

  render() {
    if (!this.state.error) return this.props.children;

    return (
      <main className="app-root" role="alert">
        <div className="mode-warning">
          <strong>Orbital Laboratory encountered a rendering error</strong>
          <span>{this.state.error.message}</span>
          <span>
            The active in-memory view cannot continue safely. Reload the application to
            restore a clean session.
          </span>
          <button className="btn btn-primary" onClick={this.reload}>
            Reload application
          </button>
        </div>
      </main>
    );
  }
}
