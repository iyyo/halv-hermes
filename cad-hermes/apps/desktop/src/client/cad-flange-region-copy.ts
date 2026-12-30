/** Labels for the flange end-view selection and its feedback fields. */
const zh = {
  start: '框选反馈', add: '框选区域', redraw: '重新框选', remove: '移除选区',
  undo: '撤销圈选', confirm: '确认选区', cancel: '取消框选', expected: '期望值（选填）',
  mark: '反馈选区', hint: '在图中拖动鼠标框选', attached: '已选区域 · 端视图第 1 页',
  rating: '图版评价', pass: '符合要求', issue: '有问题', feedback: '反馈', withdraw: '撤回评价',
  savingRating: '正在保存评价', refreshRating: '刷新评价', retry: '重试评价',
  invalidRating: '评价回执不匹配，请刷新核对', ratingUnavailable: '评价暂不可用，请检查连接后重试',
  issueNotice: '提交反馈时，将本版评价更新为“有问题”', descriptionHint: '请描述图中哪里有误',
  source: (version: number, hole: number, label?: string) => `第 ${version} 版 · 第 1 页 · ${label ?? '通孔 ' + String(hole)}`,
}

const en: typeof zh = {
  start: 'Mark an issue', add: 'Select area', redraw: 'Redraw', remove: 'Remove area',
  undo: 'Undo', confirm: 'Confirm area', cancel: 'Cancel selection', expected: 'Expected value (optional)',
  mark: 'Feedback area', hint: 'Drag to select an area', attached: 'Area selected · End view, page 1',
  rating: 'Drawing rating', pass: 'Meets requirements', issue: 'Has issues', feedback: 'Feedback', withdraw: 'Withdraw rating',
  savingRating: 'Saving rating', refreshRating: 'Refresh rating', retry: 'Retry rating',
  invalidRating: 'Unexpected rating response. Refresh to check.', ratingUnavailable: 'Rating unavailable. Check your connection and retry.',
  issueNotice: 'Submitting this report marks the revision as having issues.', descriptionHint: 'Describe the issue on the drawing',
  source: (version, hole) => `Version ${version} · Page 1 · Hole ${hole}`,
}

/** @returns Selection controls in the current desktop language. */
export function flangeRegionCopy() {
  const lang = document.documentElement.lang
  return !lang || lang.startsWith('zh') ? zh : en
}
