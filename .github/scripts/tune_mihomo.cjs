// Mihomo 公开入口的共同调优；嵌入 JS 覆写时不能依赖 require 或设备状态。
// 苹果客户端保留自身测速/DNS 语义，不调用此投影。
function tuneMihomo(config) {
  const groups = config["proxy-groups"];
  // Sub-Store 加来源前缀后，英文套餐提示仍须排除；保留所有真实来源节点。
  for (const group of groups) {
    if (typeof group.filter === "string") group.filter = group.filter.replace(
      "^(?![ ]*(?:Traffic|Expire|Expiry|Expiration)",
      "^(?![ ]*(?:【[^】]+】[ ]*)*(?:Traffic|Expire|Expiry|Expiration)");
  }
  const ai = groups.find(group => group.name === "AI");
  if (!ai || ai.type !== "select") throw new Error("缺少 AI 手选入口");
  const regions = ["美国", "日本", "新加坡"];
  const aiNames = new Set(regions.map(region => region + "-AI-自动"));
  // 兼容旧版输入，只撤销本仓库生成的来源排除项。
  const legacySourceExcludes = ["^【主来源】", "^【(?!主来源】)[^】]+】"];
  function originalExclude(value) {
    if (!value) return "";
    for (const marker of legacySourceExcludes) {
      if (value === "(?i)(?:" + marker + ")") return "";
      const tail = "|" + marker + ")";
      if (value.startsWith("(?i)(?:") && value.endsWith(tail)) {
        return "(?i)" + value.slice("(?i)(?:".length, -tail.length);
      }
    }
    return value;
  }
  // Older profiles encoded the source label in both helper selectors and their names.
  const reserveSuffix = "兜底";
  const isLegacyHelper = item => item?.type === "url-test" && item.hidden === true && item["include-all"] === true;
  function endsWithMarker(filter, marker) {
    return typeof filter === "string" && filter.startsWith("(?i)(?:")
      && (filter === "(?i)(?:" + marker + ")" || filter.endsWith("|" + marker + ")"));
  }
  const ownedHelpers = new Set();
  const restored = groups.map(group => {
    if (group.type !== "fallback" || !Array.isArray(group.proxies) || group.proxies.length !== 2) return group;
    const [primaryName, reserveName] = group.proxies, prefix = group.name + "-";
    if (primaryName !== prefix + "常用" || typeof reserveName !== "string"
      || !reserveName.startsWith(prefix) || !reserveName.endsWith(reserveSuffix)) return group;
    const label = reserveName.slice(prefix.length, -reserveSuffix.length);
    if (!label || label.trim() !== label || label.length > 128 || /[\r\n【】]/.test(label)) return group;
    const primary = groups.find(item => item.name === primaryName);
    const reserve = groups.find(item => item.name === reserveName);
    const reserveMarker = "【" + label + "】";
    const exclude = originalExclude(primary?.["exclude-filter"]);
    const excludesReserve = isLegacyHelper(primary) && endsWithMarker(exclude, reserveMarker);
    const selectsReserve = isLegacyHelper(reserve) && (reserve.filter === "(?i)" + reserveMarker
      || endsWithMarker(reserve["exclude-filter"], "^(?!.*" + reserveMarker + ")"));
    // Similar names alone do not establish that the group belongs to this migration.
    if (!excludesReserve && !selectsReserve) return group;
    if (!excludesReserve || !selectsReserve) {
      throw new Error("备用兜底结构不完整：" + group.name);
    }
    const result = { ...primary, name: group.name };
    if (Object.prototype.hasOwnProperty.call(group, "hidden")) result.hidden = group.hidden;
    else delete result.hidden;
    const tail = "|" + reserveMarker + ")";
    if (exclude === "(?i)(?:" + reserveMarker + ")") delete result["exclude-filter"];
    else result["exclude-filter"] = "(?i)" + exclude.slice("(?i)(?:".length, -tail.length);
    ownedHelpers.add(primary.name); ownedHelpers.add(reserve.name);
    return result;
  });
  groups.splice(0, groups.length, ...restored.filter(group => !ownedHelpers.has(group.name)));
  // 保留闲置节流和切换容差；短时间累计两次连接失败即复查健康，避免等待五次。
  // 只影响自动组的故障复查门槛，不增加正常定时频率或修改手选组。
  for (const group of groups) if (group.type === "url-test") {
    group.lazy = true;
    group.tolerance = 100;
    group["max-failed-times"] = 2;
  }
  const automatic = regions.map(region => {
    const source = groups.find(group => group.name === region + "-自动");
    if (!source || !source["include-all"] || !source.filter) {
      throw new Error("缺少地区节点筛选来源：" + region);
    }
    // 直接筛选地区叶节点，不能 proxies: [地区-自动]，否则仍由普通端点选路。
    return { ...source, type: "url-test", tolerance: 100, name: region + "-AI-自动", hidden: true,
      lazy: true, "max-failed-times": 2,
      url: ai.url, "expected-status": ai["expected-status"], timeout: ai.timeout };
  });
  // 普通香港组保留，但不作为 AI 的直接候选；兼容重复处理曾生成的四地区版本。
  ai.proxies = ai.proxies.filter(name => !["香港节点", "香港-自动", "香港-AI-自动"].includes(name))
    .map(name => regions.some(region => name === region + "-自动")
      ? name.replace(/-自动$/, "-AI-自动") : name);
  config["proxy-groups"] = [...groups.filter(group => !aiNames.has(group.name)
    && group.name !== "香港-AI-自动"), ...automatic];
  for (const group of config["proxy-groups"]) {
    if (!["url-test", "fallback"].includes(group.type) || !group["include-all"]) continue;
    if (!group["exclude-filter"]) continue;
    const exclude = originalExclude(group["exclude-filter"]);
    if (exclude) group["exclude-filter"] = exclude;
    else delete group["exclude-filter"];
  }

  // 地区依据当前订阅的叶节点延迟选路；跨地区入口仍按顺序故障切换。
  config["proxy-groups"] = config["proxy-groups"].map(group => {
    if (!["url-test", "fallback"].includes(group.type) || !group["include-all"] || aiNames.has(group.name)) return group;
    if (group.name.endsWith("-自动")) return { ...group, type: "url-test", lazy: true, tolerance: 50, "max-failed-times": 2 };
    if (group.name !== "自动选择") return group;
    const fallback = { ...group, type: "fallback", lazy: true, "max-failed-times": 2 };
    delete fallback.tolerance;
    return fallback;
  });

  // 已知 AI 域名解析与业务连接都跟随 AI；节点域名解析仍独立 DIRECT，避免递归。
  const servers = ["https://1.1.1.1/dns-query#AI", "https://8.8.8.8/dns-query#AI"];
  const policies = config.dns["nameserver-policy"];
  for (const name of ["openai", "anthropic", "google-gemini", "github-copilot"]) {
    const key = "rule-set:" + name;
    // 与分组投影保持一致，避免手机端缺少 Object.hasOwn 时在此处再次报错。
    if (!Object.prototype.hasOwnProperty.call(policies, key)) throw new Error("缺少 AI DNS 来源：" + key);
    policies[key] = [...servers];
  }
  const explicit = {};
  // Gemini 集合含专属静态资源，但通用 .gstatic.com 显式 DNS 在集合前。
  // 仅补专属子域，不能把整个共享 gstatic.com 改为 AI，也不改变其他策略顺序。
  for (const key of ["gemini.gstatic.com", ".gemini.gstatic.com"]) explicit[key] = [...servers];
  for (const rule of config.rules) {
    const [type, domain, target] = rule.split(",");
    if (target !== "AI" || !["DOMAIN", "DOMAIN-SUFFIX"].includes(type)) continue;
    explicit[domain] = [...servers];
    if (type === "DOMAIN-SUFFIX") explicit["." + domain] = [...servers];
  }
  config.dns["nameserver-policy"] = Object.fromEntries([
    ...Object.entries(policies).filter(([key]) => key === "rule-set:private"),
    ...Object.entries(explicit),
    ...Object.entries(policies).filter(([key]) => key !== "rule-set:private" && !Object.prototype.hasOwnProperty.call(explicit, key)),
  ]);
  // A Sub-Store name has at most one generated source prefix. The negative
  // branch prevents backtracking into that prefix when the route does not match.
  const prefix = "(?:🛟)?【[^【】]+】";
  const routeStart = "(?i)^(?:" + prefix + "|(?!" + prefix + "))";
  function matchRouteName(pattern) {
    if (pattern.startsWith(routeStart)) return pattern;
    const expr = pattern.slice(4).replaceAll("(^|[^A-Z])", "(?<![A-Z])");
    return routeStart + (expr.startsWith("^") ? expr.slice(1) : ".*" + expr);
  }
  for (const group of config["proxy-groups"]) {
    if (!group["include-all"] || !group.filter?.startsWith("(?i)")) continue;
    group.filter = matchRouteName(group.filter);
    if (group["exclude-filter"]?.startsWith("(?i)")) group["exclude-filter"] = matchRouteName(group["exclude-filter"]);
  }
  return config;
}

module.exports = { tuneMihomo };
