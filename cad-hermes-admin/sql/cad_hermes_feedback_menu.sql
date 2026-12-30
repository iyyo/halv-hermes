INSERT INTO sys_menu (
    menu_name, parent_id, order_num, path, component, query, route_name,
    is_frame, is_cache, menu_type, visible, status, perms, icon,
    create_by, create_time, update_by, update_time, remark
)
SELECT '图纸反馈中心', 0, 6, 'drawing-feedback', 'DrawingFeedback', '',
    'CadDrawingFeedback', 1, 1, 'C', '0', '0', 'cad:feedback:manage', 'message',
    'wwj', NOW(), '', NULL, '企业图纸反馈处理与复核'
WHERE NOT EXISTS (SELECT 1 FROM sys_menu WHERE perms = 'cad:feedback:manage');
