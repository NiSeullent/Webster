'use client';
/**
 * Standard loading / error / empty rendering for API-backed screens.
 *
 * - loading → skeleton
 * - 401 → sign-in prompt
 * - 404 → not found
 * - other errors (501 included: every module is built, G8.10) → error state with retry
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
  /** Human name of the feature ("Notifications"), used in the error state's title. */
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
        title={feature ? `Couldn’t load ${feature.toLowerCase()}` : 'Couldn’t load'}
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
