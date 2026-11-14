// 通知模块对外服务入口：其他领域模块只通过 service.js 使用事件去重清理。
export { clearNotificationEventState, clearNotificationEventStatePrefix } from './event-state.js';
