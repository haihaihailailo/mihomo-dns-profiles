// OpenClash 公共模板：复用已完成环境投影/精简/调优的 Mihomo 配置。
const YAML = require('yaml');
const { annotateYaml } = require('./config_comments.cjs');

const CLIENT_KEYS = [
  'tun', 'unified-delay', 'ipv6', 'mode', 'log-level', 'port', 'socks-port', 'mixed-port',
  'redir-port', 'tproxy-port', 'allow-lan', 'bind-address', 'interface-name',
  'routing-mark', 'external-controller', 'external-controller-tls',
  'external-controller-unix', 'external-controller-pipe', 'external-ui',
  'external-ui-url', 'external-controller-cors', 'secret', 'authentication',
  'skip-auth-prefixes', 'lan-allowed-ips', 'lan-disallowed-ips', 'listeners',
  'proxies', 'proxy-providers',
];
const isProcessRule = rule => /(?:^|[,(])\s*PROCESS-[A-Z-]+,/.test(rule);

function routerConfig(source) {
  const config = JSON.parse(JSON.stringify(source));
  for (const key of CLIENT_KEYS) delete config[key];
  config['find-process-mode'] = 'off';
  // GEO 数据更新由 OpenClash 管理，避免插件与内核重复调度。
  config['geo-auto-update'] = false;
  delete config['geo-update-interval'];
  config.rules = config.rules.filter(rule => !isProcessRule(rule));
  // CN Lite MMDB 不含越南；使用独立的小型 IP 规则集，不要求替换设备数据库。
  if (config.rules.some(rule => /^(GEOIP,VN,|RULE-SET,geoip-vn,)/.test(rule))) {
    config['rule-providers'] ||= {};
    config['rule-providers']['geoip-vn'] = {
      type: 'http', behavior: 'ipcidr', format: 'mrs', interval: 86400,
      'size-limit': 4194304, proxy: '节点选择',
      url: 'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geoip/vn.mrs',
      path: './ruleset/metacubex/geoip-vn.mrs',
    };
    config.rules = config.rules.map(rule => rule.replace(/^GEOIP,VN,/, 'RULE-SET,geoip-vn,'));
  }
  // 本地 OpenClash 负责 DNS 监听和 IPv6 接管，不能沿用桌面双栈地址池。
  for (const key of ['listen', 'ipv6', 'fake-ip-range6']) delete config.dns[key];
  return config;
}

function renderRouterProfiles(profiles) {
  return profiles.map(({ environment, config: source }) => {
    const config = routerConfig(source);
    const document = new YAML.Document(config);
    document.get('find-process-mode', true).type = YAML.Scalar.QUOTE_DOUBLE;
    const note = [
      `OpenClash · DNS与分流 · ${environment === '国内' ? '中国大陆' : '海外'} · 公共模板；由 build_profiles.cjs 生成，请勿手改。`,
      '不含订阅/节点，须在路由器本地接入；不能单独提供代理。不要与桌面版叠加。',
      'TUN、统一延迟、端口、运行模式、IPv6、认证及接管范围由 OpenClash 管理；不识别远端 App 包名。',
      '仅保留域名/IP 分流；开启 IPv6 前须同时配置接管和 DNS，详见 README 路由器章节。',
    ].map(line => `# ${line}\n`).join('');
    return { environment, file: `防DNS泄露-路由器-${environment}版.yaml`,
      content: annotateYaml(note + document.toString({ lineWidth: 0, aliasDuplicateObjects: false })), config };
  });
}

function renderRouterOverrides(profiles) {
  return profiles.map(({ environment, config: source }) => {
    const config = routerConfig(source);
    // Native YAML operators replace each public field. DNS is merged by field,
    // retaining device listener/IPv6 and Sub-Store's node-specific resolver policy.
    // Adapted nodes and hosts remain subscription data and are never rewritten here.
    const document = new YAML.Document(config);
    document.get('find-process-mode', true).type = YAML.Scalar.QUOTE_DOUBLE;
    const annotated = annotateYaml(document.toString({ lineWidth: 0, aliasDuplicateObjects: false }));
    // Add operators only at the public top level and DNS's immediate children.
    // Nested provider names, regular expressions and rule text stay literal data.
    let inDns = false;
    const yaml = annotated.split('\n').map(line => {
      const top = line.match(/^([a-z0-9-]+):/);
      if (top) { inDns = top[1] === 'dns'; return inDns ? 'dns+: {}\n' + line : line.replace(':', '!:'); }
      if (inDns && /^  [a-z0-9-]+:/.test(line)) return line.replace(':', '!:');
      return line;
    }).join('\n');
    const content = [
      `# OpenClash · DNS与分流 · ${environment === '国内' ? '中国大陆' : '海外'} · 原生 YAML 覆写模块；自动生成，请勿手改。`,
      '# 节点及入口适配由独立 Sub-Store 订阅提供；本模块不修改 proxies、hosts 或订阅地址。',
      '# 端口、认证、TUN、统一延迟、IPv6 由 OpenClash 管理；保留订阅节点专用 DNS。',
      '# ! 表示完整替换公共字段，避免混入订阅旧策略；DNS 按子字段合并。',
      '[General]',
      '# 模块定时下载成功后由 OpenClash 原生流程重启生效；下载失败或 HTTP 304 时不重启。',
      'RESTART = true',
      '',
      '[YAML]', yaml,
    ].join('\n');
    // Native YAML is a data file, not one shell argument. Include comments within
    // 256 KiB per module and retain the existing total source-build budget.
    if (Buffer.byteLength(content) > 256 * 1024) throw new Error('OpenClash YAML module exceeds data-file budget');
    return { environment, file: `防DNS泄露-路由器-${environment}版.conf`, content, config };
  });
}

module.exports = { routerConfig, renderRouterProfiles, renderRouterOverrides };
