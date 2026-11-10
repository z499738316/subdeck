// 资源基础路由：列表、校验、创建、导入与规则格式预览。
// 顺序是外部契约的一部分：只能追加，不能重排。
export function createResourceCoreRoutes(handlers) {
  const { resourcesHandlers } = handlers;
  return [
    {
      method: 'GET',
      path: '/api/resources',
      auth: true,
      handler: resourcesHandlers.handleListResources,
    },
    {
      method: 'GET',
      path: '/api/resources/validation',
      auth: true,
      handler: resourcesHandlers.handleValidateResources,
    },
    {
      method: 'POST',
      path: '/api/resources',
      auth: true,
      handler: resourcesHandlers.handleCreateResource,
    },
    {
      method: 'POST',
      path: '/api/resources/import',
      auth: true,
      handler: resourcesHandlers.handleImportResource,
    },
    {
      method: 'GET',
      path: '/api/rule-formats/preview',
      auth: true,
      handler: resourcesHandlers.handlePreviewRuleFormat,
    },
  ];
}
