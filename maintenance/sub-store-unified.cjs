'use strict';
// Pure local builder. The generated functions run in the existing Sub-Store collection.
// No downloader, installer, database writer or device control is provided here.
const crypto = require('node:crypto');
const { applyNodeServerAliases } = require('../.github/scripts/node_server_aliases.cjs');

function unifiedTools() {
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const map = o => o !== null && typeof o === 'object' && !Array.isArray(o);
  const fail = message => { throw Error('unified intake: ' + message); };
  const copy = o => JSON.parse(JSON.stringify(o));
  const domain = s => typeof s === 'string' && s.length <= 253 &&
    /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.?$/i.test(s) && s.includes('.') &&
    !/^\d+(?:\.\d+){3}$/.test(s) && s.replace(/\.$/, '').split('.').every(p =>
      p.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(p)) ? s.toLowerCase().replace(/\.$/, '') : null;
  function merge(target, key, value) {
    if (own(target, key) && JSON.stringify(target[key]) !== JSON.stringify(value)) fail('conflicting source data');
    target[key] = copy(value);
  }
  function selected(collection, all) {
    if (!map(collection) || !Array.isArray(collection.subscriptions) || !Array.isArray(all) || all.length > 256) fail('invalid collection context');
    const tags = collection.subscriptionTags || [];
    if (!Array.isArray(tags)) fail('invalid collection tags');
    const names = [...new Set(collection.subscriptions)];
    for (const sub of all) {
      if (!map(sub) || typeof sub.name !== 'string') fail('invalid source metadata');
      if (Array.isArray(sub.tag) && sub.tag.some(t => tags.includes(t)) && !names.includes(sub.name)) names.push(sub.name);
    }
    if (names.length > 64 || new Set(all.map(s => s.name)).size !== all.length) fail('source count or identity conflict');
    return names.map(name => {
      const sub = all.find(s => s.name === name);
      if (!sub) fail('referenced source missing');
      return sub;
    });
  }
  function fallback(sub, settings) {
    return settings.excludeFlowSources.includes(sub.name) || sub.displayName === settings.reserveLabel ||
      (Array.isArray(sub.tag) && sub.tag.includes(settings.reserveTag));
  }
  function label(sub, settings) {
    const text = fallback(sub, settings) ? settings.reserveLabel : String(sub.displayName || sub.name).trim();
    if (!text || text.length > 128 || /[\r\n【】]/.test(text)) fail('invalid source display name');
    return text;
  }
  function rawConfig(raw) {
    if (typeof raw !== 'string' || raw.length > 4 * 1024 * 1024) fail('invalid raw source');
    // URI/base64 and other native formats keep the backend's parsed nodes.
    if (!/^["']?(?:hosts|dns|proxies)["']?\s*:/m.test(raw) && !/^\s*\{/.test(raw)) return {};
    let value;
    try { value = ProxyUtils.yaml.safeLoad(raw); } catch { fail('invalid source YAML'); }
    if (!map(value)) fail('invalid source YAML map');
    return value;
  }
  function configs(raw) {
    if (!Array.isArray(raw) || raw.length > 16) fail('source-isolated raw context required');
    return raw.map(rawConfig);
  }
  function policyValue(value) {
    const values = Array.isArray(value) ? value : [value];
    if (!values.length || values.length > 16 || !values.every(s => typeof s === 'string' && s.length > 0 && s.length <= 2048 && !/[\r\n]/.test(s))) fail('invalid node resolver');
    return value;
  }
  function nodeBootstrapDefaults(value) {
    // Unscoped upstream defaults can describe a local application listener or ordinary
    // public bootstrap DNS. Neither is a private node resolver to carry to another device.
    const publicHosts = new Set(['dns.alidns.com', 'doh.pub', 'dns.google', 'cloudflare-dns.com',
      '1.1.1.1', '1.0.0.1', '8.8.8.8', '8.8.4.4', '223.5.5.5', '223.6.6.6', '119.29.29.29', '9.9.9.9']);
    const resolvers = (Array.isArray(value) ? value : [value]).filter(s => {
      let u; try { u = new URL(s); } catch { return false; }
      const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
      const ipv4 = /^\d+\.\d+\.\d+\.\d+$/.test(host);
      if (host === 'localhost' || host.endsWith('.localhost') || (ipv4 && (/^(?:0\.|127\.|10\.|192\.168\.|169\.254\.)/.test(host) ||
          /^172\.(?:1[6-9]|2\d|3[01])\./.test(host) || /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host))) ||
          host === '::' || host === '::1' || (host.includes(':') && /^(?:f[cd]|fe80:)/.test(host))) return false;
      const standardPort = !u.port || (u.protocol === 'https:' && u.port === '443') ||
        (['tls:', 'quic:'].includes(u.protocol) && u.port === '853') || (u.protocol === 'udp:' && u.port === '53');
      const ordinaryPublic = publicHosts.has(host) && standardPort && !u.search && !u.username && !u.password &&
        (u.pathname === '/dns-query' || u.pathname === '/' || u.pathname === '');
      return !ordinaryPublic;
    }).map(s => s.includes('#') ? s : s + '#DIRECT');
    return [...new Set(resolvers)];
  }
  function matching(key, host) {
    const normalized = domain(key);
    if (normalized) return normalized === host;
    const suffix = /^(?:\+\.|\*\.|\.)/.exec(key);
    const base = suffix && domain(key.slice(suffix[0].length));
    return !!base && (host.endsWith('.' + base) || (suffix[0] !== '*.' && host === base));
  }
  function sourceData(configList, before, after) {
    const hosts = Object.create(null), policies = Object.create(null), defaults = [];
    for (const config of configList) {
      if (config.hosts !== undefined) {
        if (!map(config.hosts) || Object.keys(config.hosts).length > 4096) fail('invalid hosts map');
        // Match the same canonical DNS names as the node alias adapter. This also
        // preserves hosts chains for TLS nodes whose server must not be rewritten.
        for (const [key, value] of Object.entries(config.hosts)) merge(hosts, domain(key) || key, domain(value) || value);
      }
      if (config.dns !== undefined && !map(config.dns)) fail('invalid source DNS');
      const dns = config.dns || {};
      for (const field of ['nameserver-policy', 'proxy-server-nameserver-policy']) {
        if (dns[field] === undefined) continue;
        if (!map(dns[field]) || Object.keys(dns[field]).length > 4096) fail('invalid source DNS policy');
        for (const [key, value] of Object.entries(dns[field])) {
          // Keep the two policy namespaces separate; proxy-specific entries take precedence below.
          merge(policies, field + ':' + key, policyValue(value));
        }
      }
      if (dns['proxy-server-nameserver'] !== undefined) {
        const supplied = nodeBootstrapDefaults(policyValue(dns['proxy-server-nameserver']));
        if (supplied.length) defaults.push(supplied);
      }
    }
    function resolverFor(host) {
      let resolver;
      for (const field of ['nameserver-policy', 'proxy-server-nameserver-policy']) {
        const matches = Object.entries(policies).filter(([key]) => key.startsWith(field + ':') && matching(key.slice(field.length + 1), host));
        // Exact match wins; otherwise refuse conflicting matching suffixes rather than guessing.
        // Check every normalized exact match instead of silently choosing the first spelling.
        const exact = matches.filter(([key]) => domain(key.slice(field.length + 1)) === host);
        const chosen = exact.length ? exact : matches;
        if (chosen.length) {
          const value = chosen[0][1];
          if (chosen.some(([, v]) => JSON.stringify(v) !== JSON.stringify(value))) fail('ambiguous node DNS');
          resolver = value;
        }
      }
      return resolver;
    }
    const nodeDns = Object.create(null), nodeHosts = Object.create(null);
    for (let i = 0; i < after.length; i++) {
      const host = domain(after[i].server), original = domain(before[i].server);
      if (!host) continue;
      let resolver = resolverFor(host);
      // A server alias keeps the original server's dedicated resolver when there is no target policy.
      // Apply the same exact-match and proxy-specific precedence on either side of the alias.
      if (resolver === undefined && original && original !== host) {
        resolver = resolverFor(original);
      }
      if (resolver === undefined && defaults.length) {
        if (defaults.some(v => JSON.stringify(v) !== JSON.stringify(defaults[0]))) fail('conflicting node resolver defaults');
        resolver = defaults[0];
      }
      if (resolver !== undefined) merge(nodeDns, host, resolver);
      // Copy only the exact host chain reached by a retained node, never global/wildcard hosts.
      let current = host;
      const visited = new Set();
      while (own(hosts, current)) {
        if (visited.has(current) || visited.size >= 32) fail('cyclic source hosts');
        visited.add(current); merge(nodeHosts, current, hosts[current]);
        const next = domain(hosts[current]);
        if (!next) break;
        current = next;
      }
    }
    return { nodeDns, nodeHosts };
  }
  return { own, map, fail, copy, domain, merge, selected, fallback, label, configs, sourceData };
}

function flowNumberHeader(value) {
  if (typeof value !== 'string' || value.length > 4096) return null;
  const result = {};
  for (const field of value.split(';')) {
    const match = /^\s*(upload|download|total|expire)\s*=\s*(.*?)\s*$/.exec(field);
    if (!match) continue;
    const [, key, number] = match;
    if (Object.hasOwn(result, key)) return null;
    if (key === 'expire' && number === '') result.expire = null;
    else {
      if (!/^\d+$/.test(number) || !Number.isSafeInteger(Number(number))) return null;
      result[key] = Number(number);
    }
  }
  if (result.expire === null) delete result.expire;
  return ['upload', 'download', 'total'].every(key => Object.hasOwn(result, key)) ? result : null;
}

async function unifiedFlow(subs, sourceRows, settings, options, collection) {
  if (options._req?.query?.noFlow || collection.noFlow) {
    for (const row of sourceRows) row.quotaState = 'excluded';
    return;
  }

  const t = unifiedTools(), now = Date.now(), maxAge = 7 * 86400000;
  const hash = text => require('crypto').createHash('sha256').update(text).digest('hex');
  function fragmentArgs(url) {
    const fragment = url.split('#')[1];
    if (!fragment) return {};
    let args;
    try { args = JSON.parse(decodeURIComponent(fragment)); }
    catch {
      args = Object.fromEntries(fragment.split('&').map(pair => {
        const i = pair.indexOf('=');
        return [i < 0 ? pair : pair.slice(0, i), i < 0 ? true : decodeURIComponent(pair.slice(i + 1)) || true];
      }));
    }
    if (!t.map(args)) throw Error('invalid quota URL fragment');
    return args;
  }
  const unavailable = { state: 'unavailable' };
  const countAllSources = settings.countAllCollections.includes(collection.name);
  async function sourceQuota(sub, exported) {
    if (!countAllSources && (sub.noFlow || sub.tag?.includes('不计流量') || t.fallback(sub, settings))) return;
    const custom = sub.subUserinfo;
    const remote = sub.source !== 'local' || ['localFirst', 'remoteFirst'].includes(sub.mergeSources);
    if (!remote && !custom) return countAllSources ? unavailable : undefined;
    const rawUrl = String(sub.url || '').split(/[\r\n]+/).map(s => s.trim()).find(Boolean) || '';
    const args = fragmentArgs(rawUrl);
    if (!countAllSources && args.noFlow) return;
    const flowUrl = custom && /^https?:\/\//.test(custom) ? custom : args.flowUrl;
    const effectiveUrl = flowUrl || rawUrl;
    const effectiveArgs = flowUrl ? fragmentArgs(flowUrl) : args;
    if (!countAllSources && effectiveArgs.noFlow) return;
    if (!exported) return unavailable;
    const valid = values => values && (!values.expire || values.expire * 1000 > Date.now());
    if (custom && !/^https?:\/\//.test(custom)) {
      const values = flowNumberHeader(custom);
      return valid(values) ? { values, state: 'configured', observedAt: now } : unavailable;
    }
    if (!/^https?:\/\//.test(effectiveUrl)) return unavailable;
    const backend = $substore.read('settings') || {};
    let proxy = sub.proxy || backend.defaultProxy;
    let routeKnown = true;
    if (!proxy) {
      try { proxy = require('process').env.SUB_STORE_BACKEND_DEFAULT_PROXY || ''; }
      catch { routeKnown = false; }
    }
    const ua = args.flowUserAgent || backend.defaultFlowUserAgent || flowUtils.getFlowHeaders.toString().match(/clash\.meta\/v[\d.]+/)?.[0];
    if (!ua) return unavailable;
    const headerArg = args.flowHeaders || args.headers;
    let headers = headerArg || effectiveArgs.flowHeaders || effectiveArgs.headers;
    if (typeof headers === 'string') headers = JSON.parse(headers);
    if (headers != null && !t.map(headers)) return unavailable;
    const fingerprint = hash(JSON.stringify([sub.name, rawUrl, effectiveUrl, !!flowUrl, ua, headers, proxy]));
    const slot = 'unified-flow-v2-' + hash(sub.name);
    const ttl = Math.max(1000, Math.min(86400000, Number(backend.headersCacheTtl || 900) * 1000));
    function usable(entry) {
      const age = Date.now() - entry?.observedAt;
      return entry?.fingerprint === fingerprint && Number.isFinite(age) && age >= 0 && age < maxAge &&
        valid(flowNumberHeader(entry.flow));
    }
    let saved;
    if (routeKnown) {
      try { saved = scriptResourceCache.get(slot); } catch { /* Still try the upstream. */ }
    }
    let selected = usable(saved) ? saved : null;
    // The Node backend passes the same ResourceCache instance to each script invocation.
    // Keep only in-flight work here; persistent .set() entries remain data-only.
    const runtimeKey = Symbol.for('substore.unified.quota.inflight.v1');
    const jobs = scriptResourceCache[runtimeKey] ||= new Set();
    let pending;
    for (const job of jobs) {
      if (job.slot !== slot) continue;
      if (!routeKnown || job.fingerprint !== fingerprint) job.obsolete = true;
      else if (!job.obsolete) pending = job;
    }
    const retrySlot = slot + '-retry';
    const retryMs = 60000;
    if (!selected && routeKnown) {
      try {
        const failure = scriptResourceCache.get(retrySlot);
        const age = Date.now() - failure?.failedAt;
        if (failure?.fingerprint === fingerprint && age >= 0 && age < retryMs) return unavailable;
      } catch { /* An unreadable retry marker must not suppress the request. */ }
    }
    const stale = selected && now - selected.observedAt >= ttl;
    const sinceAttempt = now - selected?.lastAttemptAt;
    const retryDue = !selected || (stale && !(sinceAttempt >= 0 && sinceAttempt < retryMs));
    async function refresh(job) {
      const started = Date.now();
      let entry;
      try {
        const quotaArgs = { ...effectiveArgs, noCache: true };
        if (countAllSources) delete quotaArgs.noFlow;
        const uncached = effectiveUrl.split('#')[0] + '#' + encodeURIComponent(JSON.stringify(quotaArgs));
        let sourceUrl = rawUrl;
        if (countAllSources && flowUrl && (t.own(args, 'noFlow') || args.flowUrl)) {
          const sourceArgs = { ...args };
          delete sourceArgs.noFlow;
          if (sourceArgs.flowUrl) sourceArgs.flowUrl = uncached;
          sourceUrl = rawUrl.split('#')[0] + '#' + encodeURIComponent(JSON.stringify(sourceArgs));
        }
        const fresh = await flowUtils.getFlowHeaders(flowUrl ? sourceUrl : uncached, ua, 10000,
          proxy || undefined, flowUrl ? uncached : undefined, headerArg);
        const values = flowNumberHeader(fresh);
        if (valid(values)) {
          const flow = Object.entries(values).map(([k, v]) => k + '=' + v).join('; ');
          entry = { fingerprint, flow, observedAt: Date.now(), lastAttemptAt: started };
        }
      } catch { /* Preserve the last valid observation. */ }
      if (job.obsolete) return null;
      if (routeKnown) {
        try {
          if (entry) scriptResourceCache.set(slot, entry, maxAge);
          else if (usable(saved)) {
            const remaining = maxAge - (Date.now() - saved.observedAt);
            if (remaining > 0) scriptResourceCache.set(slot, { ...saved, lastAttemptAt: started }, remaining);
          } else scriptResourceCache.set(retrySlot, { fingerprint, failedAt: Date.now() }, retryMs);
        } catch { /* The current response may still use the fresh observation. */ }
      }
      return entry;
    }
    if (retryDue && !pending && jobs.size < 4) {
      pending = { slot, fingerprint, obsolete: false };
      const job = pending;
      jobs.add(job);
      job.promise = refresh(job).catch(() => null).finally(() => jobs.delete(job));
    }
    // Stale data is usable immediately. All cold sources in this export share one wait budget.
    const waitMs = Math.max(0, 250 - (Date.now() - now));
    if (!selected && pending && waitMs > 0) {
      let timer;
      try {
        selected = await Promise.race([pending.promise, new Promise(done => { timer = setTimeout(done, waitMs, null); })]);
      } finally { clearTimeout(timer); }
    }
    if (!usable(selected)) return unavailable;
    return { values: flowNumberHeader(selected.flow), observedAt: selected.observedAt,
      state: Date.now() - selected.observedAt >= ttl ? 'stale' : 'available' };
  }
  const statuses = [], total = { upload: 0, download: 0, total: 0 };
  let expiry, included = 0;
  const quotaResults = await Promise.all(subs.map((sub, i) =>
    sourceQuota(sub, sourceRows[i].exported).catch(() => unavailable)));
  for (const [i, result] of quotaResults.entries()) {
    sourceRows[i].quotaState = result?.state || 'excluded';
    if (!result) continue;
    statuses.push(result);
    if (!result.values) continue;
    included++;
    for (const key of Object.keys(total)) total[key] += result.values[key];
    if (result.values.expire) expiry = expiry ? Math.min(expiry, result.values.expire) : result.values.expire;
  }
  const missing = statuses.length - included;
  const representable = included > 0 && Object.values(total).every(Number.isSafeInteger);
  const state = !representable ? 'unavailable' : missing ? 'partial' : statuses.some(s => s.state === 'stale') ? 'stale' : 'available';
  const headers = { ...options._res?.headers };
  headers['subscription-userinfo'] = representable ? `upload=${total.upload}; download=${total.download}; total=${total.total}${expiry ? '; expire=' + expiry : ''}` : null;
  headers['x-substore-flow-state'] = state;
  headers['x-substore-flow-included'] = String(included);
  headers['x-substore-flow-missing'] = String(missing);
  const times = statuses.map(s => s.observedAt).filter(Number.isFinite);
  headers['x-substore-flow-observed-at'] = times.length ? new Date(Math.min(...times)).toISOString() : 'unknown';
  if (state !== 'available') headers['plan-name'] = 'Quota ' + state + '; observed ' + headers['x-substore-flow-observed-at'];
  options._res = { ...options._res, headers };
}

function collectionNodePolicy(nodes, seenNames, protectedNodes) {
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const udpTypes = new Set(['ss', 'ssr', 'vmess', 'vless', 'trojan', 'hysteria', 'hysteria2', 'tuic', 'wireguard', 'socks5', 'anytls']);
  const metadata = new Set(['name', 'id', '_subName', '_subDisplayName', '_collectionName', '_collectionDisplayName']);
  const canonical = value => Array.isArray(value) ? value.map(canonical) :
    value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])])) : value;
  const seenConnections = new Set(), output = [];
  for (const node of nodes) {
    // Defaults express local permission, not a claim that a remote server was probed.
    // Preserve explicit choices and existing tested source-specific compatibility.
    if (node.udp === undefined && udpTypes.has(node.type)) node.udp = true;
    if (node.type === 'anytls' && node.reuse === undefined && !own(node, 'disable-reuse')) node.reuse = true;
    // AnyTLS reuses native sessions. SMUX/UOT/TFO/MPTCP require separate support;
    // none is inferred or enabled here from an airport name or an absent option.
    const key = JSON.stringify(canonical(Object.fromEntries(Object.entries(node).filter(([k]) => !metadata.has(k)))));
    // Scope deduplication to this source. Keep named dialer targets even when their
    // connection fields match, so removing an alias cannot break another node.
    if (seenConnections.has(key) && !protectedNodes.has(node)) continue;
    seenConnections.add(key);
    const name = node.name;
    let suffix = 2;
    while (seenNames.has(node.name)) node.name = name + ' · ' + suffix++;
    seenNames.add(node.name);
    output.push(node);
  }
  return output;
}

async function processCollectionNodes(proxies, targetPlatform, context) {
  const t = unifiedTools(), options = (typeof $options === 'object' && $options) || {};
  if (!t.map(context?.raw) || !context.source?._collection || !Array.isArray(proxies) || proxies.length > 4096) t.fail('collection source context required');
  delete options._unifiedNodeData;
  const settings = UNIFIED_SETTINGS;
  const subs = t.selected(context.source._collection, $substore.read('subs') || []);
  const outputs = [], nodeDns = Object.create(null), nodeHosts = Object.create(null);
  const started = Date.now();
  const audit = { sources: [], nodeProcessingMs: 0, quotaMs: 0 };
  options._unifiedIntakeAudit = audit;
  const sourceByLabel = new Map(), seenNames = new Set(), serverData = new Map();
  const referencedNames = new Set(proxies.map(p => p['dialer-proxy']).filter(s => typeof s === 'string'));
  const notice = /^\s*(?:【[^】]*】\s*)?(?:(?:traffic|expire|expiry|expiration)\s*[:：]|(?:剩余流量|套餐到期|到期时间|过期时间|流量重置)\s*[:：])/i;
  for (const sub of subs) {
    const input = proxies.filter(p => p._subName === sub.name);
    const counts = { source: sub.name, input: input.length, exported: 0, freshness: 'unknown' };
    audit.sources.push(counts);
    if (!input.length) continue; // Failed/empty sources cannot contribute DNS or quota.
    const sourceLabel = t.label(sub, settings);
    if (sourceByLabel.has(sourceLabel)) {
      const first = sourceByLabel.get(sourceLabel);
      const message = `单条订阅 ${JSON.stringify(first)} 和 ${JSON.stringify(sub.name)} 的来源显示名重复：${JSON.stringify(sourceLabel)}`;
      t.fail(message);
    }
    sourceByLabel.set(sourceLabel, sub.name);
    const raw = context.raw[sub.name];
    const configs = t.configs(raw);
    const hosts = Object.create(null);
    for (const config of configs) if (config.hosts !== undefined) {
      if (!t.map(config.hosts)) t.fail('invalid hosts map');
      for (const [key, value] of Object.entries(config.hosts)) t.merge(hosts, key, value);
    }
    const retained = input.filter(p => !notice.test(p.name));
    const adapted = applyNodeServerAliases({ proxies: t.copy(retained), hosts }).proxies;
    const protectedNodes = new Set();
    const dialerTargets = new Map();
    const inputNames = new Set(input.map(p => p.name));
    adapted.forEach((p, i) => {
      if (t.own(retained[i], 'udp')) p.udp = retained[i].udp;
      else delete p.udp;
      if (typeof p.name !== 'string' || !p.name.trim()) t.fail('invalid node name');
      const prefix = '【' + sourceLabel + '】';
      // Native include-all sorts names. Mark only reserve nodes and normalize
      // repeated unified ingestion before applying collection-wide defaults.
      if (p.name.startsWith('🛟') && p.name.includes('【' + settings.reserveLabel + '】')) p.name = p.name.slice('🛟'.length);
      if (!p.name.startsWith(prefix)) p.name = prefix + p.name;
      if (p.name.includes('【' + settings.reserveLabel + '】')) p.name = '🛟' + p.name;
      for (const alias of new Set([retained[i].name, p.name])) {
        if (!referencedNames.has(alias)) continue;
        protectedNodes.add(p);
        if (dialerTargets.has(alias)) dialerTargets.set(alias, null);
        else dialerTargets.set(alias, p);
      }
    });
    const data = t.sourceData(configs, retained, adapted);
    for (const p of adapted) {
      const host = t.domain(p.server);
      if (!host) continue;
      const value = JSON.stringify([data.nodeDns[host], data.nodeHosts[host]]);
      if (serverData.has(host) && serverData.get(host) !== value) t.fail('shared server has incompatible source DNS');
      serverData.set(host, value);
    }
    for (const [key, value] of Object.entries(data.nodeDns)) t.merge(nodeDns, key, value);
    for (const [key, value] of Object.entries(data.nodeHosts)) t.merge(nodeHosts, key, value);
    // Check all source DNS before deduplication; conflicting aliases cannot hide
    // behind a connection that otherwise appears identical.
    const unique = collectionNodePolicy(adapted, seenNames, protectedNodes);
    for (const node of unique) {
      const reference = node['dialer-proxy'];
      if (!dialerTargets.has(reference)) {
        if (typeof reference === 'string' && (reference.startsWith('【' + sourceLabel + '】') ||
            reference.startsWith('🛟【' + sourceLabel + '】') || inputNames.has(reference))) {
          t.fail('missing dialer-proxy target in source ' + sourceLabel);
        }
        continue; // References to a client policy group can only be resolved after the overlay.
      }
      const target = dialerTargets.get(reference);
      if (!target) t.fail('ambiguous dialer-proxy target in source ' + sourceLabel);
      node['dialer-proxy'] = target.name;
    }
    counts.exported = unique.length;
    outputs.push(...unique);
  }
  if (proxies.some(p => !subs.some(s => s.name === p._subName))) t.fail('unknown node source');
  const quotaStarted = Date.now();
  audit.nodeProcessingMs = quotaStarted - started;
  await unifiedFlow(subs, audit.sources, settings, options, context.source._collection);
  audit.quotaMs = Date.now() - quotaStarted;
  if (!outputs.length) t.fail('no usable nodes');
  // Request-local state only; no private DNS is put in headers, shared cache or source records.
  options._unifiedNodeData = { collection: context.source._collection.name, nodeDns, nodeHosts };
  return outputs;
}

async function operator(proxies = [], targetPlatform, context) {
  const request = typeof $options === 'object' && $options;
  if (request) delete request._unifiedIntakeError;
  try {
    return await processCollectionNodes(proxies, targetPlatform, context);
  } catch (err) {
    if (request) request._unifiedIntakeError = err.message;
    // Native ApplyOperator retries the same cloned nodes in per-node mode.
    if (proxies?.[0] && typeof proxies[0] === 'object') {
      Object.defineProperty(proxies[0], Symbol.for('sub-store.unified.intakeError'), { value: err.message, configurable: true });
    }
    throw err;
  }
}

function transformFunction(res, context) {
  const t = unifiedTools(), options = typeof $options === 'object' && $options;
  // When source-failure fallback replaces a failed collection with empty output,
  // the original error still belongs to this download, including inferred targets.
  if (options?._unifiedIntakeError) throw Error(options._unifiedIntakeError);
  const data = options?._unifiedNodeData;
  const target = options?._req?.query?.target || options?._req?.query?.platform;
  // Only native Clash/Mihomo YAML bodies are projected; other formats are unchanged.
  if (target && !/^(?:Clash|ClashMeta|mihomo|Mihomo)$/i.test(target)) return res;
  if (typeof res.body !== 'string' || !/^proxies\s*:/m.test(res.body)) {
    if (target) t.fail('invalid node export');
    return res;
  }
  if (!data || data.collection !== context?.source?._collection?.name) t.fail('missing request-local node data');
  let config;
  try { config = ProxyUtils.yaml.safeLoad(res.body); } catch { t.fail('invalid exported YAML'); }
  if (!t.map(config) || !Array.isArray(config.proxies) || !config.proxies.length) t.fail('invalid node export');
  const servers = new Set(config.proxies.map(p => t.domain(p.server)).filter(Boolean));
  const next = t.copy(config);
  if (Object.keys(data.nodeDns).length) {
    if (next.dns !== undefined && !t.map(next.dns)) t.fail('invalid exported DNS');
    next.dns ||= {};
    const policies = next.dns['proxy-server-nameserver-policy'] || {};
    if (!t.map(policies)) t.fail('invalid exported node DNS');
    for (const [host, resolver] of Object.entries(data.nodeDns)) if (servers.has(host)) t.merge(policies, host, resolver);
    next.dns['proxy-server-nameserver-policy'] = policies;
    const nodeResolvers = next.dns['proxy-server-nameserver'];
    if (Object.keys(policies).length && (nodeResolvers == null || (Array.isArray(nodeResolvers) && !nodeResolvers.length))) {
      next.dns['proxy-server-nameserver'] = ['https://223.5.5.5/dns-query#DIRECT', 'https://doh.pub/dns-query#DIRECT'];
    }
  }
  if (Object.keys(data.nodeHosts).length) {
    if (next.hosts !== undefined && !t.map(next.hosts)) t.fail('invalid exported hosts');
    next.hosts ||= {};
    for (const [host, value] of Object.entries(data.nodeHosts)) t.merge(next.hosts, host, value);
  }
  if (JSON.stringify(next) === JSON.stringify(config)) return res;
  const body = ProxyUtils.yaml.safeDump(next);
  const headers = { ...(res.headers || res.header || {}) };
  for (const key of Object.keys(headers)) if (/^(?:content-length|etag|content-md5)$/i.test(key)) delete headers[key];
  return { ...res, body, headers, header: headers };
}

const DEFAULT_SETTINGS = Object.freeze({
  excludeFlowSources: Object.freeze([]),
  countAllCollections: Object.freeze([]),
  reserveLabel: '备用',
  reserveTag: '备用兜底',
});
const intakeRetryGuard = `if (typeof $server !== 'undefined') {
  const message = $server?.[Symbol.for('sub-store.unified.intakeError')];
  if (message) throw Error(message);
}\n`;
function buildUnifiedScripts(overrides = {}) {
  const { legacyFlowSlots, ...input } = overrides;
  const settings = { ...DEFAULT_SETTINGS, ...input };
  const label = value => typeof value === 'string' && value.trim() === value && value.length > 0 &&
    value.length <= 128 && !/[\r\n【】]/.test(value);
  if (Object.keys(input).some(key => !Object.hasOwn(DEFAULT_SETTINGS, key)) ||
      ![settings.excludeFlowSources, settings.countAllCollections].every(list =>
        Array.isArray(list) && list.length <= 256 && list.every(label)) ||
      !label(settings.reserveLabel) || !label(settings.reserveTag)) throw Error('invalid unified settings');
  const common = '// Collection-wide source-isolated intake; no public policy injection.\n' + unifiedTools.toString() + '\n';
  return {
    operator: common + 'const UNIFIED_SETTINGS = ' + JSON.stringify(settings) + ';\n' +
      applyNodeServerAliases.toString() + '\n' + flowNumberHeader.toString() + '\n' + unifiedFlow.toString() + '\n' +
      collectionNodePolicy.toString() + '\n' + processCollectionNodes.toString() + '\n' + operator.toString() + '\n' + intakeRetryGuard,
    // This processor uses the native response-function contract exclusively.
    response: common + transformFunction.toString() + "\nif (typeof $res !== 'undefined') throw Error('unified intake: response function failed');\n",
  };
}
function prepareUnifiedCollection(original, expectedSha256, joinTag = '多源', settings = {}) {
  const actual = crypto.createHash('sha256').update(JSON.stringify(original)).digest('hex');
  if (actual !== expectedSha256) throw Error('reviewed collection identity mismatch');
  if (typeof joinTag !== 'string' || !joinTag.trim() || joinTag.length > 64) throw Error('invalid join tag');
  const layout = Array.isArray(original.process) ? original.process.map(p => p?.type).join('|') : '';
  const baseLayout = 'Quick Setting Operator|Regex Filter|Script Operator|Response Transformer';
  const compatibility = original.process?.[0];
  const offset = layout === 'Script Operator|' + baseLayout &&
    compatibility.customName === '组合兼容处理（原始输入）' && compatibility.args?.mode === 'script' &&
    typeof compatibility.args.content === 'string' &&
    compatibility.args.content.startsWith('// Existing source-specific compatibility lives only on collections. New sources require no script.\n') ? 1 : 0;
  if (!Array.isArray(original.subscriptions) || (original.subscriptionTags !== undefined && !Array.isArray(original.subscriptionTags)) ||
      !Array.isArray(original.process) || original.process.length !== 4 + offset ||
      layout !== (offset ? 'Script Operator|' : '') + baseLayout ||
      original.process.some(p => p.disabled)) throw Error('unreviewed collection processor layout');
  const scripts = buildUnifiedScripts(settings), candidate = JSON.parse(JSON.stringify(original));
  candidate.subscriptionTags = [...new Set([...(candidate.subscriptionTags || []), joinTag])];
  candidate.firstSubFlow = false;
  candidate.process[2 + offset] = { ...candidate.process[2 + offset], args: { mode: 'script', content: scripts.operator } };
  candidate.process[3 + offset] = { ...candidate.process[3 + offset], args: { mode: 'script', content: scripts.response } };
  return candidate;
}
// For POST /api/preview/collection only. Return counts, never the node list or credentials.
function buildIntakeAuditPreview(collection, settings = {}) {
  const preview = JSON.parse(JSON.stringify(collection));
  const stage = preview.process?.at(-2);
  const expected = buildUnifiedScripts(settings).operator;
  if (stage?.type !== 'Script Operator' || stage.args?.content !== expected) throw Error('audit operator identity mismatch');
  stage.args.content = 'function intakeForAudit($options) {\n' + expected + '\nreturn operator;\n}\n' +
    `async function operator(proxies, platform, context) {
      const request = {};
      try { await intakeForAudit(request)(proxies, platform, context); }
      catch (err) {
        if (err.message !== 'unified intake: no usable nodes' || !request._unifiedIntakeAudit) throw err;
      }
      const audit = request._unifiedIntakeAudit;
      return [{ name: "intake-audit", type: "ss", server: "127.0.0.1", port: 1,
        audit, missing: audit.sources.filter(s => !s.exported).map(s => s.source) }];
    }\n` + intakeRetryGuard;
  return preview;
}
module.exports = { buildUnifiedScripts, prepareUnifiedCollection, buildIntakeAuditPreview, DEFAULT_SETTINGS };
