INSERT INTO sys_menu (
    menu_name, parent_id, order_num, path, component, query, route_name,
    is_frame, is_cache, menu_type, visible, status, perms, icon,
    create_by, create_time, update_by, update_time, remark
)
SELECT '企业知识', 0, 7, 'drawing-rules', 'DrawingRules', '',
    'CadDrawingRules', 1, 1, 'C', '0', '0', 'cad:rule:list', 'documentation',
    'wwj', NOW(), '', NULL, '企业资料与阀杆方头规则'
WHERE NOT EXISTS (SELECT 1 FROM sys_menu WHERE perms = 'cad:rule:list');

INSERT INTO sys_menu (
    menu_name, parent_id, order_num, path, is_frame, is_cache, menu_type,
    visible, status, perms, icon, create_by, create_time
)
SELECT actions.title, parent.menu_id, actions.seq, '#', 1, 1, 'F',
    '0', '0', actions.permission, '#', 'wwj', NOW()
FROM sys_menu parent
CROSS JOIN (
    SELECT '资料与候选维护' title, 1 seq, 'cad:rule:edit' permission
    UNION ALL SELECT '候选审核', 2, 'cad:rule:review'
    UNION ALL SELECT '规则发布与回滚', 3, 'cad:rule:publish'
) actions
WHERE parent.perms = 'cad:rule:list'
AND NOT EXISTS (SELECT 1 FROM sys_menu assigned WHERE assigned.perms = actions.permission);
