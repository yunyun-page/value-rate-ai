import React from 'react';

interface EmptyStateAction {
  label: string;
  onClick?: () => void;
  href?: string;
  icon?: React.ReactNode;
}

interface EmptyStateProps {
  icon?: React.ReactNode;
  title: string;
  description?: string;
  action?: EmptyStateAction;
}

export function EmptyState({ icon, title, description, action }: EmptyStateProps) {
  return (
    <div className="surface-frame p-6 sm:p-10 text-center space-y-3">
      {icon && (
        <div className="flex justify-center text-ink-variant" aria-hidden="true">
          {icon}
        </div>
      )}
      <p className="text-base font-medium text-carbon">{title}</p>
      {description && <p className="text-sm text-ink-variant">{description}</p>}
      {action &&
        (action.href ? (
          <a href={action.href} className="vr-btn-primary text-xs px-4 py-2">
            <span>{action.label}</span>
            {action.icon}
          </a>
        ) : (
          <button
            type="button"
            onClick={action.onClick}
            className="vr-btn-primary text-xs px-4 py-2"
          >
            <span>{action.label}</span>
            {action.icon}
          </button>
        ))}
    </div>
  );
}
