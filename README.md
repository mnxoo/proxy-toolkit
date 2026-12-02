# proxy-toolkit

个人代理工具脚本、小组件、模块与通用规则集仓库（主要面向 **Egern** 与 **Stash**）。

## 目录结构

```text
proxy-toolkit/
├── egern/
│   ├── widgets/          # Egern 桌面/锁屏小组件脚本 (.js)
│   ├── modules/          # Egern 模块清单 (.yaml)
│   └── scripts/          # Egern 请求/响应/定时/网络脚本 (.js)
├── stash/
│   ├── overrides/        # Stash 覆写 (.stoverride)
│   ├── tiles/            # Stash 磁贴面板脚本 (.js)
│   └── scripts/          # Stash 常规脚本 (.js)
├── shared/
│   └── rules/            # 跨端通用规则集 (.list)
└── .github/workflows/    # Push 自动语法校验 (JS + YAML)
```

## Egern 模块导入

- **Proxy Control Widget（代理状态与一键 Start/Stop 小组件）**：
  ```
  https://raw.githubusercontent.com/mnxoo/proxy-toolkit/main/egern/modules/proxy-control.yaml
  ```
  在 Egern 中进入 `Tools → Modules → +` 粘贴上述链接保存后，前往 `Analytics` 左上角 Widget Gallery 即可添加到 iPhone 桌面或锁屏。

## 安全约定

- 本仓库为公开仓库，严禁提交包含订阅地址、节点密码或私有 Token 的主配置文件。
- 本地私有配置请使用 `*.local.yaml` 或放入 `configs/private/`（已加入 `.gitignore`）。
