# Mihomo DNS 与分流

提供面向中国大陆及海外网络的 DNS 和分流覆写。先在客户端导入自己的节点或订阅，再按所在网络、客户端选择一份覆写。

| 用途 | 中国大陆 | 海外 |
| --- | --- | --- |
| 支持 JavaScript 的桌面或手机客户端 | [JS](防DNS泄露-国内版.js) | [JS](防DNS泄露-国外版.js) |
| 支持 YAML 覆写的桌面或手机客户端 | [YAML](防DNS泄露-国内版.yaml) | [YAML](防DNS泄露-国外版.yaml) |
| OpenClash 原生远程覆写 | [CONF](防DNS泄露-路由器-国内版.conf) | [CONF](防DNS泄露-路由器-国外版.conf) |
| OpenClash YAML 模板 | [YAML](防DNS泄露-路由器-国内版.yaml) | [YAML](防DNS泄露-路由器-国外版.yaml) |

在 GitHub 打开所选文件，复制 **Raw** 地址即可订阅。Mihomo 管理公共 DNS、策略组、分流规则。节点、认证、监听端口和网络接管由客户端管理。路由器若需要 IPv6，应同时配置 OpenClash 的 IPv6 接管与 DNS。可选的 [Tailscale 模块](maintenance/openclash-tailscale-fake-ip.conf) 让 Tailscale 域名返回真实地址。

中国大陆版对国内服务优先使用国内解析，海外版对常规域名使用境外解析。两版都将已识别的 AI 域名交给 AI 策略组。公共规则集在配置的 `rule-providers` 中逐项列出来源与更新间隔。

JS 覆写会保留订阅提供的节点专用 DNS 策略和可跨设备使用的专用解析地址。只有节点域名使用这些地址；订阅只给出常见公共引导 DNS 或本地监听地址时，使用对应地区的节点解析默认值。

## 构建与验证

需要 Node.js 22 或更新版本和 Python 3。执行以下命令即可从共同策略生成八份配置并校验。

```sh
npm ci --ignore-scripts
npm run build:profiles
python .github/scripts/validate_health_checks.py
```

共同策略在 [.github/config/shared.yaml](.github/config/shared.yaml)，桌面和路由器投影位于 [.github/scripts](.github/scripts)。`npm run check:profiles` 可以只检查仓库内的生成结果。

## Sub-Store

[组合处理器](maintenance/sub-store-unified.cjs) 从各条原始订阅读取节点、别名与节点专用 DNS，再按组合生成节点和响应处理脚本。主用和备用可以各自指定订阅或标签。启用组合或请求级 `noFlow` 会跳过额度查询。启用额度统计时，符合条件的来源限并发查询。

`buildUnifiedScripts()` 返回 `operator` 和 `response`。可按组合传入 `excludeFlowSources`（排除的来源名）、`reserveLabel`（备用显示名）、`reserveTag`（备用标签），以及 `countAllCollections`（明确要求把所有来源计入额度的组合名）。默认的两个名称列表为空。订阅链接和节点凭据由使用者在 Sub-Store 中配置。
