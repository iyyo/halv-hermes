---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2027-01-01-drawing-photo-original

[English](2027-01-01-drawing-photo-original.md) | 中文

## 概述

ImageAttachmentRef 新增可选字段 originalFile，关联聊天预览图和桌面 Host 留存的图纸原件。会话格式沿用当前版本。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2027-01-01-drawing-photo-original
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-24-session-auto-resume-source"
    after: "0c4556c4caad6df8b4c64218a0853ee0fde01ac96a2aad660888bbbb7c5c02cf"
    decision: same-version
  - root: "event:assistant/attempt"
    previous: "2026-09-16-session-format-v4"
    after: "bfa3c30f91f2dd4a16f7ca26e6f68cb5501c33afe292a729d6c0e2daea12214c"
    decision: same-version
  - root: "event:assistant/message"
    previous: "2026-09-16-session-format-v4"
    after: "85a8bd34ad414772e6572791bfafd0a51a7cdb10cb877c74fa5c8441df572d2d"
    decision: same-version
  - root: "event:compaction/summary"
    previous: "2026-09-16-session-format-v4"
    after: "f3eb5dafbc75ad929e31064fa3422dfdff4757d705eca94e63aa5fd2872e72f6"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-24-session-auto-resume-source"
    after: "cfe93f57056e573f8b507bff5b366da56dc29e7f73e151613e52a2d108683891"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-24-session-auto-resume-source"
    after: "d66b679d95f25cba7ace2fa85b2af453db12c5a7eb0d467cb6804f96e7cef544"
    decision: same-version
  - root: "event:system/message"
    previous: "2026-10-21-system-section-admissions"
    after: "0da2c17452cb523ec9389b1e80818b4f9368ce6b1ac361a7c1b3171a3dc2ac8c"
    decision: same-version
  - root: "event:team/message/queued"
    previous: "2026-09-16-session-format-v4"
    after: "9ef7cc6ba333905c73cdb32f3791c09c040fab23f6c8829ad75d8d5e047c235f"
    decision: same-version
  - root: "event:tool/ptc-dispatch"
    previous: "2026-10-05-ptc-operation-metadata"
    after: "aefe9e753d9c5227a6c881e5cd5ceb7c977b597ccac4a26542f7e850d54394d4"
    decision: same-version
  - root: "event:tool/result"
    previous: "2026-09-16-session-format-v4"
    after: "642a07a0a0c94056ed69218158b4eb86173b89fe20ebb07429a6e1956181f164"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-24-session-auto-resume-source"
    after: "80d5ca6cfdccdcf8fd5ae1ede8b3749df64b5953ff18431650307793b4fbcf73"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

旧读取器继续按照已有附件标识、尺寸和媒体类型读取预览图。新读取器将缺少原件引用的历史图片标记为预览。不同原件可能生成相同的预览图，制图时需核对会话已提交的文件引用和原件内容。

<a id="verification"></a>
## 验证

apps/desktop-host/tests/cad-history-images.spec.ts 的上传与回放用例通过，覆盖会话内读取、JSONL 冷读、恢复会话、1 MiB 两侧的原件、预览相同的不同原件和旧记录。

<a id="dev-note"></a>
## 开发备注

无。
