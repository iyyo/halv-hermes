INSERT INTO sys_menu (
    menu_name, parent_id, order_num, path, component, query, route_name,
    is_frame, is_cache, menu_type, visible, status, perms, icon,
    create_by, create_time, update_by, update_time, remark
)
SELECT '桌面端管理', 0, 5, 'desktop-management', 'DesktopManagement', '',
    'CadDesktopManagement', 1, 0, 'C', '0', '0', 'cad:desktop:list', 'monitor',
    'admin', NOW(), '', NULL, 'Windows 桌面授权与版本发布'
WHERE NOT EXISTS (SELECT 1 FROM sys_menu WHERE perms = 'cad:desktop:list');

INSERT IGNORE INTO sys_role_menu (role_id, menu_id)
SELECT r.role_id, m.menu_id FROM sys_role r CROSS JOIN sys_menu m
WHERE r.role_key = 'admin' AND m.perms = 'cad:desktop:list';
