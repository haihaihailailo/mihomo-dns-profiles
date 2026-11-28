// 客户端合并逻辑；OVERRIDE 数据由 shared.yaml 在构建时注入。
// 本文件不单独导入客户端，不维护 DNS、规则或分组的数据副本。
function deepClone(value) {
  return JSON.parse(JSON.stringify(value));
}

function main(config) {
  const next = deepClone(OVERRIDE);
  // 客户端设备字段保留显式 false、0、空数组；缺省不补设备值。
  // IPv6 由最终客户端的顶层开关门控。JS 输入可能是旧订阅值，
  // 不据此关闭公共 DNS 能力，避免后续在客户端开启 IPv6 时仍被旧值锁住。
  for (const [section, keys] of Object.entries({
    tun: ["enable", "device", "stack", "auto-route", "auto-detect-interface", "strict-route",
      "mtu", "gso", "gso-max-size", "auto-redirect", "inet4-address", "inet6-address",
      "udp-timeout", "iproute2-table-index", "iproute2-rule-index", "endpoint-independent-nat",
      "include-interface", "exclude-interface", "include-mac-address", "exclude-mac-address",
      "include-package", "exclude-package", "include-android-user", "include-uid", "exclude-uid", "include-uid-range", "exclude-uid-range"],
    // 私有机场解析器来自节点订阅，公共层不得覆盖。
    dns: ["listen", "proxy-server-nameserver-policy"],
  })) {
    for (const key of keys) {
      if (config[section] && Object.prototype.hasOwnProperty.call(config[section], key)) {
        next[section][key] = deepClone(config[section][key]);
      }
    }
  }
  Object.assign(config, next);
  return config;
}
