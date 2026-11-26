# 新工具插件标准模板 (`_template`)

复制整个 `_template` 目录为 `apps/web/src/tools/<new-tool-id>/` 即可开始扩展新功能：

1. 修改 `manifest.ts` 的 `id`、`name`、`mobileName`、`order` 与 `status`；
2. 在 `schema.ts` 定义带 `schemaVersion` 的配置模型；
3. 在 `core/` 编写纯 TypeScript 算法（严禁导入 React / DOM）；
4. 在 `ui/` 使用 `platform/ui` 组件实现桌面端与手机端适配界面；
5. 在 `apps/web/src/platform/registry/index.ts` 注册插件，运行 `pnpm check:all`。
