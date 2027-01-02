/** A located side profile alone does not establish a section cut. */
export function viewName(id: string, profile: boolean) {
  switch (id) {
    case 'drawing-body': return '主图区域'
    case 'connection-end-A': return '连接端 A 端视图'
    case 'connection-end':
    case 'end': return '端视图'
    case 'section':
    case 'section-view': return profile ? '侧视轮廓' : '剖视图'
    case 'front-view': return '主视图'
    default: return id
  }
}

export const dimensionNames = {
  D: '外径 D', D1: '分度圆直径 D1', D2: '内侧圆直径 D2', holeDiameter: '连接孔直径', holeCount: '连接孔数',
}
