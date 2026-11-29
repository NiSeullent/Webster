'use client';
/**
 * Standard loading / error / empty / not-implemented rendering for API-backed screens.
 *
 * - loading → skeleton
 * - 501 (server module not built yet) → "Coming soon" (never an error)
 * - 401 → sign-in prompt
 * - other errors → error state with retry
 * - empty → the screen's empty state
 */
import type { ReactNode } from 'react';
import { isApiError, isNetworkError } from '@webster/sdk';
import { Button, ButtonLink, EmptyState, SkeletonList, type EmptyStateProps } from '@/ui';

export interface QueryStateProps {
  loading: boolean;
  error: unknown;
  /** True when loaded successfully but there is nothing to show. */
  empty?: boolean;
  emptyState?: EmptyStateProps;
  onRetry?: () => void;
  /** Human name of the feature for the not-implemented state ("Notifications"). */
  feature?: string;
  skeletonRows?: number;
  children?: ReactNode;
}

export function errorMessage(error: unknown): string {
  if (isApiError(error)) return error.message || `Request failed (${error.status})`;
  if (isNetworkError(error)) return 'Can’t reach WEBSTER. Check your connection.';
  return 'Something went wrong.';
}

export function QueryState({ loading, error, empty, emptyState, onRetry, feature, skeletonRows = 5, children }: QueryStateProps) {
  if (loading && !error) return <SkeletonList rows={skeletonRows} />;
  if (error) {
    if (isApiError(error) && error.status === 501) {
      return (
        <EmptyState
          icon="info"
          tone="info"
          title="Coming soon"
          description={`${feature ?? 'This feature'} isn’t available on this server yet.`}
        />
      );
    }
    if (isApiError(error) && error.status === 401) {
      return <EmptyState icon="lock" title="Sign in to continue" action={<ButtonLink href="/login" variant="primary">Sign in</ButtonLink>} />;
    }
    if (isApiError(error) && error.status === 404) {
      return <EmptyState icon="info" title="Not found" description="This isn’t available, or it was removed." />;
    }
    return (
      <EmptyState
        icon="alert"
        tone="danger"
        title="Couldn’t load"
        description={errorMessage(error)}
        action={onRetry ? <Button onClick={onRetry}>Try again</Button> : undefined}
      />
    );
  }
  if (empty && emptyState) return <EmptyState {...emptyState} />;
  return <>{children}</>;
}

/** "Load more" footer for cursor lists. */
export function LoadMore({ hasMore, loading, onClick }: { hasMore: boolean; loading: boolean; onClick: () => void }) {
  if (!hasMore) return null;
  return (
    <div style={{ display: 'flex', justifyContent: 'center', padding: 'var(--wui-space-lg) 0' }}>
      <Button onClick={onClick} loading={loading}>
        Load more
      </Button>
    </div>
  );
}
