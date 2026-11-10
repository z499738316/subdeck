// 通知渠道与投递记录路由。
// 顺序是外部契约的一部分：只能追加，不能重排。
export function createNotificationRoutes(handlers) {
  const { notificationHandlers } = handlers;
  return [
    {
      method: 'GET',
      path: '/api/notification-channels',
      auth: true,
      handler: notificationHandlers.handleListNotificationChannels,
    },
    {
      method: 'POST',
      path: '/api/notification-channels',
      auth: true,
      handler: notificationHandlers.handleCreateNotificationChannel,
    },
    {
      method: 'POST',
      path: '/api/notification-channels/test',
      auth: true,
      handler: notificationHandlers.handleTestNotificationDraft,
    },
    {
      method: 'POST',
      path: /^\/api\/notification-channels\/(\d+)\/test$/,
      auth: true,
      handler: notificationHandlers.handleTestNotificationChannel,
    },
    {
      method: 'PATCH',
      path: /^\/api\/notification-channels\/(\d+)\/enabled$/,
      auth: true,
      handler: notificationHandlers.handleSetNotificationChannelEnabled,
    },
    {
      method: 'PUT',
      path: /^\/api\/notification-channels\/(\d+)$/,
      auth: true,
      handler: notificationHandlers.handleUpdateNotificationChannel,
    },
    {
      method: 'DELETE',
      path: /^\/api\/notification-channels\/(\d+)$/,
      auth: true,
      handler: notificationHandlers.handleDeleteNotificationChannel,
    },
    {
      method: 'GET',
      path: '/api/notification-deliveries',
      auth: true,
      handler: notificationHandlers.handleListNotificationDeliveries,
    },
  ];
}
