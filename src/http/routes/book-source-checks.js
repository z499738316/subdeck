import { authRoute } from './route.js';

// 书源体检路由。
// 顺序是外部契约的一部分：只能追加，不能重排。
export function createBookSourceCheckRoutes(handlers) {
  const { bookSourceCheckHandlers } = handlers;
  return [
    authRoute(
      'GET',
      '/api/book-source-checks',
      bookSourceCheckHandlers.handleBookSourceCheckOverview,
    ),
    authRoute(
      'GET',
      '/api/book-source-checks/estimate',
      bookSourceCheckHandlers.handleEstimateBookSourceCheck,
    ),
    authRoute(
      'GET',
      '/api/book-source-checks/aggregate-preview',
      bookSourceCheckHandlers.handlePreviewBookSourceHealthAggregate,
    ),
    authRoute(
      'GET',
      '/api/book-source-checks/runs',
      bookSourceCheckHandlers.handleListBookSourceCheckRuns,
    ),
    authRoute(
      'POST',
      '/api/book-source-checks/runs',
      bookSourceCheckHandlers.handleStartBookSourceCheckRun,
    ),
    authRoute(
      'GET',
      /^\/api\/book-source-checks\/runs\/([^/]+)\/export$/,
      bookSourceCheckHandlers.handleExportBookSourceCheckRun,
    ),
    authRoute(
      'GET',
      /^\/api\/book-source-checks\/runs\/([^/]+)$/,
      bookSourceCheckHandlers.handleGetBookSourceCheckRun,
    ),
    authRoute(
      'POST',
      /^\/api\/book-source-checks\/runs\/([^/]+)\/cancel$/,
      bookSourceCheckHandlers.handleCancelBookSourceCheckRun,
    ),
    authRoute(
      'POST',
      /^\/api\/book-source-checks\/([^/]+)\/check$/,
      bookSourceCheckHandlers.handleRecheckBookSource,
    ),
    authRoute(
      'GET',
      /^\/api\/book-source-checks\/([^/]+)$/,
      bookSourceCheckHandlers.handleBookSourceCheckDetail,
    ),
  ];
}
