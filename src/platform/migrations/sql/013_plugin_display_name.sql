-- 插件自定义显示名：host_plugins 加可空列 display_name（宿主侧展示元数据）。
-- 只增不改：无默认值、不回填、不动既有列与数据；显示名不参与路由/ID/权限匹配。
-- 升级/回滚/启停/重启/宿主重启保留该列；卸载随行删除，重装恢复 manifest 默认名。
ALTER TABLE host_plugins ADD COLUMN display_name TEXT;
