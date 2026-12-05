// Catches a crash in one screen so the sidebar and top bar keep working.
import { Component, type ReactNode } from 'react';

export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="panel" role="alert" style={{ padding: 24, maxWidth: 560 }}>
        <h2 style={{ margin: '0 0 6px' }}>This screen hit a problem</h2>
        <p className="muted small" style={{ margin: '0 0 14px' }}>
          Nothing was lost. Reload the page to try again. If it keeps happening, tell whoever looks after this app: {this.state.error.message}
        </p>
        <button className="btn btn-primary btn-sm" onClick={() => window.location.reload()}>
          Reload
        </button>
      </div>
    );
  }
}
