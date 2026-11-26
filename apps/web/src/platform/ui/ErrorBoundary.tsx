import React from 'react';

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div className="card">
          <div className="alert alert-err">
            <div>
              <strong>页面渲染遇到异常：</strong>
              <span>{this.state.error.message}</span>
            </div>
          </div>
          <button className="btn btn-primary" onClick={() => this.setState({ error: null })}>
            重新加载当前模块
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
