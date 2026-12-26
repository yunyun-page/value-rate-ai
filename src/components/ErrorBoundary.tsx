import React from 'react';

interface ErrorBoundaryProps {
  /** Short label used in the fallback message and console context. */
  label: string;
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string | null;
}

/**
 * Client-side error boundary for React islands.
 * Prevents a single rendering failure from blanking the whole island/page.
 */
export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, message: null };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : String(error),
    };
  }

  componentDidCatch(error: unknown) {
    if (typeof console !== 'undefined') {
      console.error(`[ValueRate AI] ${this.props.label} island error`, error);
    }
  }

  private handleRetry = () => {
    this.setState({ hasError: false, message: null });
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }
    return (
      <div
        role="alert"
        className="surface-frame p-5 space-y-3"
        data-island-error={this.props.label}
      >
        <p className="text-sm font-semibold text-carbon">
          {this.props.label} 영역을 표시하는 중 오류가 발생했습니다.
        </p>
        <p className="text-xs text-ink-variant break-words">
          페이지를 새로고침하거나 아래 버튼으로 다시 시도해 주세요.
          {this.state.message ? ` (${this.state.message})` : ''}
        </p>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={this.handleRetry} className="vr-btn-secondary text-xs px-3.5 py-2">
            다시 시도
          </button>
          <a href="/" className="vr-btn-secondary text-xs px-3.5 py-2 inline-flex items-center">
            홈으로 이동
          </a>
        </div>
      </div>
    );
  }
}
