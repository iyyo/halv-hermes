INSERT INTO sys_menu (
    menu_name, parent_id, order_num, path, component, query, route_name,
    is_frame, is_cache, menu_type, visible, status, perms, icon,
    create_by, create_time, update_by, update_time, remark
)
SELECT '技能管理', 0, 6, 'skill-sync', 'DesktopSkillReleases', '',
    'CadSkillSync', 1, 0, 'C', '0', '0', 'cad:skill-sync:list', 'time-range',
    'admin', NOW(), '', NULL, '技能包同步汇总与版本管理'
WHERE NOT EXISTS (SELECT 1 FROM sys_menu WHERE perms = 'cad:skill-sync:list');

UPDATE sys_menu SET menu_name = '技能管理', remark = '统一技能导入、版本发布与使用记录'
WHERE perms = 'cad:skill-sync:list';

INSERT IGNORE INTO sys_role_menu (role_id, menu_id)
SELECT r.role_id, m.menu_id FROM sys_role r CROSS JOIN sys_menu m
WHERE r.role_key = 'admin' AND m.perms = 'cad:skill-sync:list';
