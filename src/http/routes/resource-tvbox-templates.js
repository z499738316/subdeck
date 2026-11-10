// 资源 TVBox 模板更新与预览路由。
// 顺序是外部契约的一部分：只能追加，不能重排。
export function createResourceTvboxTemplateRoutes(handlers) {
  const { resourcesHandlers } = handlers;
  return [
    {
      method: 'PUT',
      path: /^\/api\/resources\/(\d+)\/tvbox-templates$/,
      auth: true,
      handler: resourcesHandlers.handleUpdateTvboxTemplates,
    },
    {
      method: 'POST',
      path: /^\/api\/resources\/(\d+)\/tvbox-templates\/preview$/,
      auth: true,
      handler: resourcesHandlers.handlePreviewTvboxTemplates,
    },
  ];
}
