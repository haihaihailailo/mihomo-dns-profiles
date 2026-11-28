'use strict';
// Shared, memory-only checks for the collection operator and response transformer.
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const YAML = require('yaml');
const clone = value => JSON.parse(JSON.stringify(value));
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const quota = 'upload=10; download=20; total=1000';

function createFixture(intake, settings, primaryCollection) {
  const { excludeFlowSources, countAllCollections, reserveLabel } = { ...intake.DEFAULT_SETTINGS, ...settings };
  const [reserveSource] = excludeFlowSources, [reserveCollection] = countAllCollections;
  assert(reserveSource && reserveCollection, 'fixture needs a reserve source and a separate quota collection');
  const scripts = intake.buildUnifiedScripts(settings);
  const prepareUnifiedCollection = (collection, sha, tag) =>
    intake.prepareUnifiedCollection(collection, sha, tag, settings);
  const buildIntakeAuditPreview = collection => intake.buildIntakeAuditPreview(collection, settings);
  const collection = { name: primaryCollection, displayName: '示例主用', subscriptions: [reserveSource, 'old'], subscriptionTags: [],
    ignoreFailedRemoteSub: true, firstSubFlow: true, untouched: { keep: true }, process: [
      { type: 'Quick Setting Operator', args: { udp: 'DEFAULT' } },
      { type: 'Regex Filter', args: { regex: ['到期'], keep: false } },
      { type: 'Script Operator', args: { mode: 'script', content: 'old quota' } },
      { type: 'Response Transformer', args: { mode: 'script', content: 'old DNS' } },
    ] };
  const candidate = prepareUnifiedCollection(collection, sha(JSON.stringify(collection)));
  const node = (source, name = 'Singapore', server = (source === reserveSource ? 'reserve' : source) + '.example.test') => ({
    name, type: 'ss', server, port: 443, cipher: 'aes-128-gcm', password: 'synthetic-only',
    udp: false, tfo: false, mptcp: false, _subName: source,
  });
  const source = (name, extra = {}) => ({ name, displayName: name === reserveSource ? reserveLabel : name,
    source: 'remote', url: 'https://' + (name === reserveSource ? 'reserve' : name) + '.invalid/sub#cacheKey=keep-original', tag: [], ...extra });
  const subs = [source(reserveSource), source('old'), source('new', { tag: ['多源'] })];
  function environment({ sources = subs, nodes = [node(reserveSource), node('old'), node('new')], raw,
    flow = () => quota, cache = new Map(), sharedResource, options = {}, settings = {}, envProxy, col = candidate } = {}) {
    const calls = [], logs = [], cacheWrites = [];
    const db = { subs: sources, settings: { defaultFlowUserAgent: 'synthetic-UA', ...settings } };
    const opts = { _req: { query: { target: 'ClashMeta' } }, ...options };
    const context = { source: { _collection: col }, raw: raw || Object.fromEntries(sources.map(s => [s.name, ['ss://synthetic']])) };
    const realm = vm.createContext({ URL, setTimeout, clearTimeout, ProxyUtils: { yaml: { safeLoad: YAML.parse, safeDump: YAML.stringify } },
      $options: opts, $substore: { read: key => db[key], write: () => { throw Error('collection database write forbidden'); },
        info: x => logs.push(x), error: x => logs.push(x) },
      scriptResourceCache: sharedResource || { get: key => cache.get(key), set: (key, value, ttl) => { cache.set(key, clone(value)); cacheWrites.push({ key, value: clone(value), ttl }); } },
      flowUtils: { getFlowHeaders: async (...args) => { calls.push(args); return flow(...args); },
        normalizeFlowHeader: value => ({ 'subscription-userinfo': value }) },
      require: name => {
        if (name === 'process') return { env: { SUB_STORE_BACKEND_DEFAULT_PROXY: envProxy } };
        assert.equal(name, 'crypto'); return crypto;
      },
    });
    vm.runInContext(scripts.operator + '\n' + scripts.response, realm, { timeout: 1000 });
    async function run() {
      realm.nodes = clone(nodes); realm.context = context;
      return clone(await vm.runInContext('operator(nodes,"ClashMeta",context)', realm, { timeout: 1000 }));
    }
    function transform(nodes_, target = 'ClashMeta', body, responseHeaders = {}) {
      opts._req.query.target = target;
      realm.response = { body: body === undefined ? YAML.stringify({ proxies: nodes_.map(p => {
        const result = clone(p); delete result._subName; return result;
      }) }) : body, headers: responseHeaders, status: 200 };
      realm.responseContext = { source: context.source };
      return clone(vm.runInContext('transformFunction(response,responseContext)', realm, { timeout: 1000 }));
    }
    return { run, transform, opts, context, realm, calls, cache, cacheWrites, db, nodes, logs };
  }
  return { reserveSource, reserveCollection, reserveLabel, scripts, prepareUnifiedCollection,
    buildIntakeAuditPreview, collection, candidate, node, source, subs, environment };
}

async function runUnifiedChecks({ intake, settings, profileRoot, primaryCollection = 'sample-primary', requireMemoryPolicy = false }) {
  if (process.platform === 'win32' && (requireMemoryPolicy || process.env.SUBSTORE_TEST_POLICY_PATH)) {
    const file = process.env.SUBSTORE_TEST_POLICY_PATH;
    assert(file && process.env.SUBSTORE_TEST_POLICY_SHA256, 'outer memory policy receipt required');
    const raw = fs.readFileSync(file); assert.equal(sha(raw), process.env.SUBSTORE_TEST_POLICY_SHA256);
    const policy = JSON.parse(raw); assert.equal(policy.automaticSwitch, false);
    const profile = process.env.CODEX_TEST_MEMORY_PROFILE || policy.defaultProfile;
    assert(['daily', 'idle'].includes(profile));
    // The shared policy owns each profile; idle is no longer necessarily half of daily.
    for (const name of ['daily', 'idle']) assert([1024, 2048, 4096].includes(policy.profiles[name].hostReserveMiB));
    assert(os.freemem() >= (policy.profiles[profile].hostReserveMiB + 64) * 1024 ** 2, 'selected host reserve');
  }
  if (process.platform === 'win32' && !process.env.SUBSTORE_TEST_POLICY_PATH) assert(os.freemem() >= 1088 * 1024 ** 2, 'available memory');
  const { reserveSource, reserveCollection, reserveLabel, scripts, prepareUnifiedCollection,
    buildIntakeAuditPreview, collection, candidate, node, source, subs, environment } =
    createFixture(intake, settings, primaryCollection);
  assert.deepEqual(collection.subscriptionTags, []); assert.equal(collection.firstSubFlow, true);
  assert.deepEqual(candidate.subscriptions, collection.subscriptions);
  assert.deepEqual(candidate.process.slice(0, 2), collection.process.slice(0, 2));
  assert.deepEqual(candidate.untouched, collection.untouched);
  assert.deepEqual(candidate.subscriptionTags, ['多源']); assert.equal(candidate.firstSubFlow, false);
  assert.throws(() => prepareUnifiedCollection(collection, 'wrong'), /identity mismatch/);
  assert.throws(() => prepareUnifiedCollection({ ...collection, process: [] }, sha(JSON.stringify({ ...collection, process: [] }))), /layout/);
  const withCompatibility = { ...clone(collection), name: reserveCollection, subscriptions: [reserveSource], subscriptionTags: ['备用'],
    process: [{ type: 'Script Operator', customName: '组合兼容处理（原始输入）', args: { mode: 'script',
      content: '// Existing source-specific compatibility lives only on collections. New sources require no script.\nconst SOURCE_COMPATIBILITY = {};\n' } }, ...clone(collection.process)] };
  const reviewedCompatibility = clone(withCompatibility);
  const reserveCandidate = prepareUnifiedCollection(withCompatibility, sha(JSON.stringify(withCompatibility)), '备用');
  assert.deepEqual(withCompatibility, reviewedCompatibility);
  assert.deepEqual(reserveCandidate.process.slice(0, 3), reviewedCompatibility.process.slice(0, 3));
  assert.deepEqual(reserveCandidate.subscriptions, [reserveSource]);
  assert.deepEqual(reserveCandidate.subscriptionTags, ['备用'], 'reserve must never be joined to the main tag');
  assert.equal(reserveCandidate.process[3].args.content, scripts.operator);
  assert.equal(reserveCandidate.process[4].args.content, scripts.response);
  const reserveNodes = [node(reserveSource)];
  const reserve = environment({ col: reserveCandidate, nodes: reserveNodes, flow: () => quota + '; expire=' });
  const reserveOutput = await reserve.run();
  assert.deepEqual(reserve.calls.map(args => new URL(args[0]).hostname), ['reserve.invalid']);
  assert.equal(reserve.opts._res.headers['subscription-userinfo'], quota);
  assert.equal(reserve.opts._res.headers['x-substore-flow-included'], '1');
  assert.equal(reserve.opts._res.headers['x-substore-flow-missing'], '0');
  assert.equal(reserve.opts._res.headers['x-substore-flow-state'], 'available');
  for (const invalid of [quota + '; expire=; expire=0', quota + '; expire=invalid', 'upload=; download=1; total=3; expire=']) {
    const bad = environment({ col: reserveCandidate, nodes: reserveNodes, flow: () => invalid });
    assert.deepEqual(await bad.run(), reserveOutput);
    assert.equal(bad.opts._res.headers['subscription-userinfo'], null);
  }
  const noReserveQuota = environment({ col: reserveCandidate, nodes: reserveNodes, flow: () => undefined });
  assert.deepEqual(await noReserveQuota.run(), reserveOutput);
  assert.equal(noReserveQuota.opts._res.headers['subscription-userinfo'], null);
  assert.equal(noReserveQuota.opts._res.headers['x-substore-flow-missing'], '1');
  assert.equal(noReserveQuota.opts._res.headers['x-substore-flow-state'], 'unavailable');
  const secondFlowUrl = 'https://reserve-quota.invalid/quota#noFlow';
  const reserveSources = [
    source(reserveSource, { tag: ['备用'], url: 'https://reserve.invalid/sub#noFlow' }),
    source('second', { tag: ['备用', '不计流量'], noFlow: true,
      url: 'https://second.invalid/sub#' + encodeURIComponent(JSON.stringify({ noFlow: true, flowUrl: secondFlowUrl })) }),
    source('primaryOnly', { tag: ['多源'] }),
  ];
  const mixedReserve = { col: reserveCandidate, sources: reserveSources,
    nodes: [node(reserveSource), node('second'), node('second', 'SG 02', 'sg2.example.test')] };
  const allReserve = environment({ ...mixedReserve, flow: url => url.includes('reserve.invalid') ? quota : 'upload=5; download=7; total=200' });
  const allOutput = await allReserve.run();
  assert.equal(allOutput.length, 3);
  assert.equal(allReserve.opts._res.headers['subscription-userinfo'], 'upload=15; download=27; total=1200');
  assert.equal(allReserve.opts._res.headers['x-substore-flow-included'], '2');
  assert.equal(allReserve.opts._res.headers['x-substore-flow-state'], 'available');
  assert.deepEqual(allReserve.calls.map(args => new URL(args[0]).hostname), ['reserve.invalid', 'second.invalid']);
  const quotaArgs = url => JSON.parse(decodeURIComponent(new URL(url).hash.slice(1)));
  const secondCall = allReserve.calls[1];
  assert.equal(quotaArgs(allReserve.calls[0][0]).noFlow, undefined);
  assert.equal(quotaArgs(secondCall[0]).noFlow, undefined);
  assert.equal(quotaArgs(secondCall[0]).flowUrl, secondCall[4]);
  assert.equal(quotaArgs(secondCall[4]).noFlow, undefined);
  const partialReserve = environment({ ...mixedReserve, flow: url => url.includes('reserve.invalid') ? quota : undefined });
  assert.deepEqual(await partialReserve.run(), allOutput);
  assert.equal(partialReserve.opts._res.headers['subscription-userinfo'], quota);
  assert.equal(partialReserve.opts._res.headers['x-substore-flow-state'], 'partial');
  assert.equal(partialReserve.opts._res.headers['x-substore-flow-missing'], '1');
  const localReserve = environment({ ...mixedReserve, sources: [reserveSources[0], source('second', { source: 'local', tag: ['备用'] })] });
  assert.deepEqual(await localReserve.run(), allOutput);
  assert.equal(localReserve.opts._res.headers['x-substore-flow-missing'], '1');
  assert.equal(localReserve.calls.length, 1);
  console.log('Reserve quota: manual/tag overlap, multiple nodes per source, all members counted once, missing quota preserves nodes PASS');
  const unreviewed = clone(withCompatibility); unreviewed.process[0].args.content = 'unknown prefix';
  assert.throws(() => prepareUnifiedCollection(unreviewed, sha(JSON.stringify(unreviewed))), /layout/);
  const disabled = clone(withCompatibility); disabled.process[0].disabled = true;
  assert.throws(() => prepareUnifiedCollection(disabled, sha(JSON.stringify(disabled))), /layout/);
  const e = environment(); const out = await e.run();
  assert.equal(out.length, 3); assert.equal(out[2].name, '【new】Singapore');
  assert.equal(out[0].name, '🛟【' + reserveLabel + '】Singapore'); assert.equal(e.calls.length, 2);
  assert(!e.calls.some(args => args[0].includes('reserve.invalid')));
  assert.equal(e.opts._res.headers['subscription-userinfo'], 'upload=20; download=40; total=2000');
  assert.equal(e.opts._res.headers['x-substore-flow-state'], 'available');
  assert.deepEqual(e.nodes, [node(reserveSource), node('old'), node('new')]);
  assert.deepEqual(out.map(p => [p.udp, p.tfo, p.mptcp]), [[false, false, false], [false, false, false], [false, false, false]]);
  const idempotent = environment({ nodes: out }); assert.deepEqual(await idempotent.run(), out);
  const lateSource = environment({ sources: [subs[0], subs[1], source('龘新来源', { tag: ['多源'] })],
    nodes: [node(reserveSource), node('old'), node('龘新来源')] });
  const lateNodes = await lateSource.run();
  assert.equal(lateNodes.map(p => p.name).sort().at(-1), lateNodes[0].name,
    '名称排在备用之后的新机场也必须先于兜底');
  for (let i = 0; i < lateNodes.length; i++) {
    const { name: originalName, ...original } = lateSource.nodes[i];
    const { name: adaptedName, ...adapted } = lateNodes[i];
    assert.deepEqual(adapted, original, '排序标记不得改动节点连接参数');
  }
  const uri = e.transform(out, 'Surge', 'ss://unchanged'); assert.equal(uri.body, 'ss://unchanged');
  assert.equal(e.transform(out, 'JSON', '[{"server":"x"}]').body, '[{"server":"x"}]');
  assert.equal(YAML.parse(e.transform(out).body).dns, undefined);
  const raw = { [reserveSource]: ['ss://synthetic'], old: ['hosts:\n  old.example.test: alias.example.test\ndns:\n  nameserver-policy:\n    "+.example.test": [https://1.1.1.1/dns-query]\n    unrelated.test: [https://2.2.2.2/dns-query]\n'],
    new: ['dns:\n  proxy-server-nameserver: [https://9.9.9.9:8446/dns-query]\n  nameserver: [https://8.8.8.8/dns-query]\n'] };
  const dns = environment({ raw }); const changed = await dns.run();
  assert.equal(changed[1].server, 'alias.example.test'); assert.equal(changed[1].udp, false);
  const response = dns.transform(changed, 'ClashMeta', undefined, { 'subscription-userinfo': quota, 'Content-Length': '1', ETag: 'old', 'custom-header': 'keep' });
  const result = YAML.parse(response.body);
  const defaultNodeResolvers = ['https://223.5.5.5/dns-query#DIRECT', 'https://doh.pub/dns-query#DIRECT'];
  assert.deepEqual(result.dns, {
    'proxy-server-nameserver-policy': { 'alias.example.test': ['https://1.1.1.1/dns-query'], 'new.example.test': ['https://9.9.9.9:8446/dns-query#DIRECT'] },
    'proxy-server-nameserver': defaultNodeResolvers,
  });
  const configuredResolvers = ['https://9.9.9.9/dns-query'];
  const configured = dns.transform(changed, 'ClashMeta', YAML.stringify({
    proxies: changed, dns: { 'proxy-server-nameserver': configuredResolvers },
  }));
  assert.deepEqual(YAML.parse(configured.body).dns['proxy-server-nameserver'], configuredResolvers);
  assert.equal(result.rules, undefined); assert.equal(result['proxy-groups'], undefined);
  assert.equal(response.headers.ETag, undefined); assert.equal(response.headers['Content-Length'], undefined);
  assert.equal(response.headers['subscription-userinfo'], quota); assert.equal(response.headers['custom-header'], 'keep');
  assert(!JSON.stringify(response.headers).includes('8446'));
  const bootstrap = environment({ raw: { [reserveSource]: ['dns:\n  proxy-server-nameserver: [https://dns.alidns.com/dns-query, https://doh.pub/dns-query]\n'],
    old: ['dns:\n  proxy-server-nameserver: [udp://127.0.0.1:7874, udp://10.0.0.1:53, "tls://[::1]:853"]\n'],
    new: ['dns:\n  proxy-server-nameserver: [https://resolver.example.test:8446/private/dns-query]\n'] } });
  const bootstrapOut = await bootstrap.run();
  assert.deepEqual(YAML.parse(bootstrap.transform(bootstrapOut).body).dns, { 'proxy-server-nameserver-policy': {
    'new.example.test': ['https://resolver.example.test:8446/private/dns-query#DIRECT'] },
    'proxy-server-nameserver': defaultNodeResolvers,
  });
  assert.equal(bootstrapOut.length, 3);
  // DNS names are case-insensitive; the trailing root dot must not drop a retained hosts chain.
  const canonicalHosts = environment({ nodes: [node(reserveSource), node('old'), {
    ...node('new', 'US TLS', 'EDGE.Example.Test.'), type: 'trojan', password: 'synthetic-only',
  }], raw: { [reserveSource]: ['ss://synthetic'], old: ['ss://synthetic'], new: [YAML.stringify({
    hosts: { 'EDGE.EXAMPLE.TEST.': 'Alias.Example.Test.', 'ALIAS.EXAMPLE.TEST.': '192.0.2.7', 'unrelated.test': '192.0.2.8' },
    dns: { 'proxy-server-nameserver-policy': { 'edge.example.test': ['https://resolver.example.test/dns-query#DIRECT'] } },
  })] } });
  const canonicalNodes = await canonicalHosts.run();
  const canonicalExport = YAML.parse(canonicalHosts.transform(canonicalNodes).body);
  assert.deepEqual(canonicalExport.hosts, { 'edge.example.test': 'alias.example.test', 'alias.example.test': '192.0.2.7' });
  assert.equal(canonicalExport.proxies[2].server, 'EDGE.Example.Test.', 'TLS node identity must not be rewritten');
  const aliasPolicies = environment({ nodes: [node(reserveSource), node('old', 'US alias', 'edge.old.example.test'), node('new')],
    raw: { [reserveSource]: ['ss://synthetic'], new: ['ss://synthetic'], old: [YAML.stringify({
      hosts: { 'edge.old.example.test': 'alias.remote.test' },
      dns: { 'nameserver-policy': { '+.old.example.test': ['https://broad.example.test/dns-query'],
        'EDGE.OLD.EXAMPLE.TEST.': ['https://exact.example.test/dns-query'] } },
    })] } });
  const aliasNodes = await aliasPolicies.run();
  assert.deepEqual(YAML.parse(aliasPolicies.transform(aliasNodes).body).dns['proxy-server-nameserver-policy'], {
    'alias.remote.test': ['https://exact.example.test/dns-query'],
  });
  const conflictingExact = environment({ raw: { [reserveSource]: ['ss://synthetic'], old: ['ss://synthetic'], new: [YAML.stringify({
    dns: { 'nameserver-policy': { 'NEW.EXAMPLE.TEST.': ['https://one.example.test/dns-query'],
      'new.example.test': ['https://two.example.test/dns-query'] } },
  })] } });
  await assert.rejects(conflictingExact.run(), /ambiguous node DNS/);
  for (const file of ['防DNS泄露-国内版.js', '防DNS泄露-国外版.js']) {
    const realm = vm.createContext({ input: clone(canonicalExport) });
    vm.runInContext(fs.readFileSync(path.join(profileRoot, file), 'utf8'), realm, { timeout: 1000 });
    const merged = clone(vm.runInContext('main(input)', realm, { timeout: 1000 }));
    assert.deepEqual(merged.hosts, canonicalExport.hosts);
    assert.deepEqual(merged.dns['proxy-server-nameserver-policy'], canonicalExport.dns['proxy-server-nameserver-policy']);
    assert.deepEqual(merged.proxies, canonicalExport.proxies);
  }
  const failedRaw = environment({ raw: { ...raw, new: undefined } }); await assert.rejects(failedRaw.run(), /raw context/);
  const cycle = environment({ raw: { ...raw, old: ['hosts:\n  old.example.test: old.example.test\n'] } }); await assert.rejects(cycle.run(), /cyclic/);
  const collision = environment({ nodes: [node(reserveSource), node('old', 'same', 'shared.test'), node('new', 'same', 'shared.test')],
    raw: { ...raw, old: ['dns:\n  proxy-server-nameserver: [https://1.1.1.1/dns-query]\n'] } });
  await assert.rejects(collision.run(), /incompatible|conflicting/);
  const missing = environment({ nodes: [node(reserveSource), node('old'), node('unknown')] }); await assert.rejects(missing.run(), /unknown node source/);
  const labels = environment({ sources: [subs[0], { ...subs[1], displayName: '星海' }, { ...subs[2], displayName: ' 星海 ' }] });
  const conflict = { message: 'unified intake: 单条订阅 "old" 和 "new" 的来源显示名重复："星海"' };
  for (const script of [scripts.operator, buildIntakeAuditPreview(candidate).process.at(-2).args.content]) {
    if (script !== scripts.operator) vm.runInContext(script, labels.realm);
    await assert.rejects(labels.run(), conflict);
    // The native shortcut retries each cloned node after function mode throws.
    assert.throws(() => vm.runInContext(`{ const $server = nodes[0]; ${script} }`, labels.realm), conflict);
    assert.doesNotThrow(() => vm.runInContext(`{ const $server = {}; ${script} }`, labels.realm));
    assert.doesNotMatch(JSON.stringify(labels.realm.nodes), /来源显示名重复/);
  }
  assert.equal(labels.calls.length, 0, 'display name conflicts stop before quota requests');
  const sameConnection = { ...node('old', 'SG first'), id: 'parse-1', _subDisplayName: 'old',
    'plugin-opts': { mode: 'websocket', tls: true }, 'unknown-connection-field': { b: 2, a: 1 } };
  const reordered = { ...node('old', 'SG second'), id: 'parse-2', _subDisplayName: 'old',
    'unknown-connection-field': { a: 1, b: 2 }, 'plugin-opts': { tls: true, mode: 'websocket' } };
  const duplicate = environment({ nodes: [sameConnection, reordered] });
  const deduped = await duplicate.run(); assert.equal(deduped.length, 1);
  assert.equal(deduped[0].name, '【old】SG first'); assert.equal(deduped[0]._subName, 'old');
  assert.equal(deduped[0].id, 'parse-1'); assert.deepEqual(duplicate.nodes, [sameConnection, reordered]);
  assert.equal(duplicate.calls.length, 1, 'duplicates must not duplicate source quota');
  const variants = [node('old'), { ...node('old'), password: 'other-synthetic' }, { ...node('old'), port: 8443 },
    { ...node('old'), sni: 'different.example.test' }, { ...node('old'), udp: true },
    { ...node('old'), 'unknown-connection-field': 1 }, { ...node('old'), 'ws-opts': { path: '/other' } }];
  const varied = await environment({ nodes: variants }).run(); assert.equal(varied.length, variants.length);
  assert.equal(new Set(varied.map(p => p.name)).size, variants.length);
  assert.equal(varied[1].name, '【old】Singapore · 2');
  assert.deepEqual(await environment({ nodes: varied }).run(), varied, 'dedup/defaults/naming must be idempotent');
  const separateSources = await environment({ nodes: [node('old', 'SG', 'same.example.test'), node('new', 'SG', 'same.example.test')] }).run();
  assert.deepEqual(separateSources.map(p => p._subName), ['old', 'new'], 'never dedup away another airport identity');
  const chained = await environment({ nodes: [node('old', 'SG'), node('old', '【old】target'),
    { ...node('old', 'chained', 'other.example.test'), 'dialer-proxy': '【old】target' }] }).run();
  assert.equal(chained.length, 3); assert(chained.some(p => p.name === chained[2]['dialer-proxy']));
  const rawChain = environment({ nodes: [node('old', '入口'), node('new', '入口'),
    { ...node('old', '落地', 'end.example.test'), 'dialer-proxy': '入口' }] });
  const chainOutput = await rawChain.run();
  assert.equal(chainOutput.find(n => n.name === '【old】落地')['dialer-proxy'], '【old】入口');
  assert.deepEqual(await environment({ nodes: chainOutput }).run(), chainOutput);
  const external = await environment({ nodes: [{ ...node('old'), 'dialer-proxy': '节点选择' }] }).run();
  assert.equal(external[0]['dialer-proxy'], '节点选择');
  assert.deepEqual(clone(rawChain.opts._unifiedIntakeAudit.sources).map(s => [s.source, s.exported, s.freshness]),
    [[reserveSource, 0, 'unknown'], ['old', 2, 'unknown'], ['new', 1, 'unknown']]);
  assert(!JSON.stringify(rawChain.transform(chainOutput)).includes('_unifiedIntakeAudit'));
  const previewEnv = environment({ nodes: [node('old')] });
  const auditPreview = buildIntakeAuditPreview(candidate);
  vm.runInContext(auditPreview.process.at(-2).args.content, previewEnv.realm);
  const [report] = await previewEnv.run();
  assert.deepEqual(report.missing, [reserveSource, 'new']);
  assert.deepEqual(report.audit.sources.map(s => [s.source, s.input, s.exported, s.quotaState]),
    [[reserveSource, 0, 0, 'excluded'], ['old', 1, 1, 'available'], ['new', 0, 0, 'unavailable']]);
  assert(!JSON.stringify(report).includes('synthetic-only'));
  assert.equal(candidate.process.at(-2).args.content, scripts.operator);
  const noNodes = environment({ nodes: [] });
  await assert.rejects(noNodes.run(), /no usable nodes/);
  vm.runInContext(auditPreview.process.at(-2).args.content, noNodes.realm);
  const [emptyReport] = await noNodes.run();
  assert.deepEqual(emptyReport.missing, [reserveSource, 'old', 'new']);
  assert.deepEqual(emptyReport.audit.sources.map(s => s.quotaState), ['excluded', 'unavailable', 'unavailable']);
  assert.equal(noNodes.calls.length, 0);
  const noQuota = environment({ flow: () => undefined, sources: [subs[0], subs[1], { ...subs[2], subUserinfo: quota }] });
  vm.runInContext(auditPreview.process.at(-2).args.content, noQuota.realm);
  const [quotaReport] = await noQuota.run();
  assert.deepEqual(quotaReport.missing, []);
  assert.deepEqual(quotaReport.audit.sources.map(s => [s.exported, s.quotaState]),
    [[1, 'excluded'], [1, 'unavailable'], [1, 'configured']]);
  assert(!JSON.stringify(quotaReport).includes('.invalid'));
  await assert.rejects(environment({ nodes: [node('old', '入口'), node('old', '入口', 'second.example.test'),
    { ...node('old', '落地'), 'dialer-proxy': '入口' }] }).run(), /ambiguous dialer-proxy target/);
  const defaultInputs = ['ss', 'trojan', 'vmess', 'vless', 'hysteria', 'hysteria2', 'tuic', 'wireguard', 'socks5', 'anytls', 'http', 'ssh'].map(type =>
    ({ ...node('new', type), type, udp: undefined }));
  const defaults = await environment({ nodes: defaultInputs }).run();
  for (const p of defaults) {
    assert.equal(p.udp, ['http', 'ssh'].includes(p.type) ? undefined : true);
    assert.equal(p.reuse, p.type === 'anytls' ? true : undefined);
    assert.equal(p.smux, undefined); assert.equal(p.tfo, false); assert.equal(p.mptcp, false);
  }
  const explicit = await environment({ nodes: [
    { ...node('new', 'reuse disabled'), type: 'anytls', reuse: false, 'idle-session-timeout': 17 },
    { ...node('new', 'native disabled'), type: 'anytls', 'disable-reuse': true },
    { ...node('new', 'native enabled'), type: 'anytls', 'disable-reuse': false },
    { ...node('new', 'tested mux'), smux: { enabled: true, protocol: 'h2mux' }, 'udp-over-tcp': true },
  ] }).run();
  assert.equal(explicit[0].reuse, false); assert.equal(explicit[0]['idle-session-timeout'], 17);
  assert.equal(explicit[1].reuse, undefined); assert.equal(explicit[1]['disable-reuse'], true);
  assert.equal(explicit[2].reuse, undefined); assert.equal(explicit[2]['disable-reuse'], false);
  assert.deepEqual(explicit[3].smux, { enabled: true, protocol: 'h2mux' }); assert.equal(explicit[3]['udp-over-tcp'], true);
  assert(explicit.every(p => p.udp === false), 'explicit UDP disable survives all defaults');
  console.log('Collection exact dedup, source identity, name collisions, UDP/native reuse defaults and five-processor preservation PASS');
  const info = environment({ nodes: [node(reserveSource), node('new', 'TRAFFIC: 1 GB'), node('old')] }); assert.equal((await info.run()).length, 2);
  assert.equal(info.opts._res.headers['x-substore-flow-state'], 'partial');
  const zero = environment({ flow: () => 'upload=0; download=0; total=0' }); await zero.run(); assert.equal(zero.opts._res.headers['subscription-userinfo'], 'upload=0; download=0; total=0');
  const unknown = environment({ flow: () => undefined }); await unknown.run(); assert.equal(unknown.opts._res.headers['subscription-userinfo'], null);
  assert.equal(unknown.opts._res.headers['x-substore-flow-state'], 'unavailable');
  const partial = environment({ flow: url => url.includes('old') ? quota : undefined }); await partial.run();
  assert.equal(partial.opts._res.headers['x-substore-flow-state'], 'partial'); assert.equal(partial.opts._res.headers['x-substore-flow-missing'], '1');
  for (const [name, noFlow, query] of [
    [primaryCollection, false, { target: 'ClashMeta', noFlow: 'true' }],
    [reserveCollection, true, { target: 'ClashMeta' }],
  ]) {
    const skipped = environment({
      nodes: [node('old')], options: { _req: { query } },
      col: { ...candidate, name, noFlow, subscriptions: ['old'], subscriptionTags: [] },
      raw: { old: [YAML.stringify({ proxies: [node('old')], dns: {
        'proxy-server-nameserver-policy': { 'old.example.test': ['https://9.9.9.9/dns-query'] },
      } })] },
    });
    const profile = YAML.parse(skipped.transform(await skipped.run()).body);
    assert.equal(profile.proxies.length, 1);
    assert.deepEqual(profile.dns['proxy-server-nameserver-policy']['old.example.test'], ['https://9.9.9.9/dns-query']);
    assert.equal(skipped.calls.length, 0, 'noFlow must not query an upstream quota');
    assert.equal(skipped.cacheWrites.length, 0);
    assert.equal(skipped.opts._res, undefined, 'noFlow must not add quota response headers');
    assert.equal(skipped.opts._unifiedIntakeAudit.sources[0].quotaState, 'excluded');
  }

  let finishSlowQuota;
  const mixedSpeed = environment({
    nodes: [node('old'), node('new')],
    col: { ...candidate, subscriptions: ['old', 'new'], subscriptionTags: [] },
    flow: url => url.includes('old.invalid')
      ? new Promise(resolve => { finishSlowQuota = resolve; })
      : quota,
  });
  try {
    assert.equal((await mixedSpeed.run()).length, 2);
    assert.equal(mixedSpeed.calls.length, 2);
    assert.equal(mixedSpeed.opts._res.headers['x-substore-flow-state'], 'partial');
    assert.equal(mixedSpeed.opts._res.headers['subscription-userinfo'], quota,
      'a later fast source must count in the first export while the first source is pending');
  } finally {
    finishSlowQuota?.(quota);
    await new Promise(resolve => setImmediate(resolve));
  }
  const excluded = environment({ sources: [subs[0], subs[1], { ...subs[2], tag: ['多源', '不计流量'] }] }); await excluded.run(); assert.equal(excluded.calls.length, 1);
  const failedSource = environment({ nodes: [node(reserveSource), node('old')], raw: { [reserveSource]: ['ss://x'], old: ['ss://x'], new: [] } });
  await failedSource.run(); assert.equal(failedSource.calls.length, 1);
  assert.equal(failedSource.opts._res.headers['subscription-userinfo'], quota);
  assert.equal(failedSource.opts._res.headers['x-substore-flow-state'], 'partial');
  assert.equal(failedSource.opts._res.headers['x-substore-flow-included'], '1');
  assert.equal(failedSource.opts._res.headers['x-substore-flow-missing'], '1');
  for (const exempt of [{ tag: ['多源', '不计流量'] }, { source: 'local' }, { noFlow: true }, { url: 'https://unused.invalid/#noFlow' }]) {
    const missingExempt = environment({ nodes: [node('old')], sources: [subs[0], subs[1], { ...subs[2], ...exempt }] });
    await missingExempt.run();
    assert.equal(missingExempt.opts._res.headers['x-substore-flow-state'], 'available');
    assert.equal(missingExempt.opts._res.headers['x-substore-flow-missing'], '0');
    assert.equal(missingExempt.calls.length, 1);
  }
  const customHeaders = JSON.stringify({ headers: { Authorization: 'synthetic' }, flowHeaders: { 'X-Quota': 'synthetic' }, flowUserAgent: 'quota-UA' });
  const header = environment({ sources: [subs[0], { ...subs[1], url: 'https://old.invalid/sub#' + encodeURIComponent(customHeaders) }, subs[2]] });
  await header.run(); assert.equal(header.calls[0][1], 'quota-UA'); assert.deepEqual(clone(header.calls[0][5]), { 'X-Quota': 'synthetic' });
  const cached = environment({ cache: e.cache, flow: () => { throw Error('secret upstream failure'); } });
  await cached.run(); assert.equal(cached.calls.length, 0); // within native header TTL
  const oldEntries = new Map([...e.cache].map(([k, v]) => [k, { ...v, observedAt: Date.now() - 3600000, lastAttemptAt: Date.now() - 3600000 }]));
  const stale = environment({ cache: oldEntries, flow: () => { throw Error('secret upstream failure'); } }); await stale.run();
  assert.equal(stale.opts._res.headers['x-substore-flow-state'], 'stale');
  assert.deepEqual(clone(stale.opts._unifiedIntakeAudit.sources).map(s => s.quotaState), ['excluded', 'stale', 'stale']);
  assert(stale.calls.length > 0 && stale.calls.every(args => args[2] === 10000));
  const immediateRetry = environment({ cache: stale.cache, flow: () => { throw Error('unexpected retry'); } });
  await immediateRetry.run();
  assert.equal(immediateRetry.calls.length, 0);
  assert.deepEqual(clone(immediateRetry.opts._res.headers), clone(stale.opts._res.headers));
  assert(stale.cacheWrites.every(w => w.ttl < 7 * 86400000 - 3500000)); assert(!stale.logs.join('').includes('secret'));
  const expired = environment({ cache: new Map([...oldEntries].map(([k, v]) => [k, { ...v, observedAt: Date.now() - 8 * 86400000 }])), flow: () => undefined });
  await expired.run(); assert.equal(expired.opts._res.headers['subscription-userinfo'], null);
  const drift = environment({ cache: e.cache, sources: [subs[0], { ...subs[1], url: 'https://different.invalid/sub' }, subs[2]], flow: () => undefined });
  await drift.run(); assert.equal(drift.opts._res.headers['x-substore-flow-state'], 'partial');
  const legacy = environment({ flow: () => undefined, sources: [subs[0], source('Flow cloud', { tag: ['多源'] })], nodes: [node(reserveSource), node('Flow cloud')],
    col: { ...candidate, subscriptions: [reserveSource] } });
  const md5 = crypto.createHash('md5').update('synthetic-UAhttps://Flow cloud.invalid/sub').digest('hex');
  legacy.cache.set('flow-last-good-flower-v1', { fingerprint: md5, flow: quota, observedAt: Date.now() - 3600000 });
  const legacySource = legacy.db.subs[1];
  legacy.cache.set('unified-flow-v1-' + sha(legacySource.name), {
    fingerprint: sha(JSON.stringify([legacySource.name, legacySource.url, { 'user-agent': 'synthetic-UA' }, '', ''])),
    flow: quota, observedAt: Date.now(),
  });
  legacy.db['#sub-store-cached-headers-resource'] = JSON.stringify({ [md5]: { data: quota, time: Date.now() + 900000 } });
  await legacy.run(); assert.equal(legacy.opts._res.headers['subscription-userinfo'], null); assert(legacy.cache.has('flow-last-good-flower-v1'));
  // Model the upstream cache key without a proxy. Only noCache on the effective URL bypasses it.
  const secondQuota = 'upload=4; download=5; total=900';
  for (const custom of [false, true]) {
    const url = 'https://old.invalid/feed#cacheKey=keep-original';
    const bodyUrl = 'https://quota.invalid/account#' + encodeURIComponent(JSON.stringify({ headers: { 'X-Account': 'fixture' } }));
    const cache = new Map(), weak = new Map(), requests = [];
    let currentQuota = quota, clock = Date.now();
    function readQuota(rawUrl, ua, timeout, proxy, flowUrl) {
      assert.equal(!!flowUrl, custom);
      const [endpoint, fragment] = (flowUrl || rawUrl).split('#');
      const args = JSON.parse(decodeURIComponent(fragment));
      if (custom) assert.equal(args.headers['X-Account'], 'fixture');
      else assert.equal(args.cacheKey, 'keep-original');
      if (!args.noCache && weak.has(endpoint)) return weak.get(endpoint);
      requests.push(proxy);
      if (!currentQuota) throw Error('synthetic offline');
      weak.set(endpoint, currentQuota);
      return currentQuota;
    }
    async function download(proxy, defaultProxy, envProxy) {
      const single = environment({ sources: [subs[0], source('old', { url, proxy, subUserinfo: custom ? bodyUrl : undefined })],
        nodes: [node('old')], settings: { defaultProxy }, envProxy, cache, flow: readQuota });
      single.realm.Date = class extends Date { static now() { return clock; } };
      assert.equal((await single.run()).length, 1);
      return single.opts._res.headers['subscription-userinfo'];
    }
    assert.equal(await download('route-A'), quota);
    currentQuota = undefined;
    assert.equal(await download('route-B'), null);
    currentQuota = secondQuota;
    clock += 59999;
    assert.equal(await download('route-B'), null);
    assert.deepEqual(requests, ['route-A', 'route-B']);
    assert.equal(await download('route-A'), quota, 'a failed B request preserves the previous A observation');
    clock += 1;
    assert.equal(await download('route-B'), secondQuota);
    assert.equal(await download('route-B'), secondQuota);
    currentQuota = undefined;
    assert.equal(await download(undefined, 'route-C'), null);
    assert.equal(await download(undefined, undefined, 'route-D'), null);
    assert.equal(await download(), null);
    assert.deepEqual(requests, ['route-A', 'route-B', 'route-B', 'route-C', 'route-D', undefined]);
  }
  const retryCache = new Map();
  const baseUrl = 'https://input.invalid/sub';
  async function coldDownload(url, nodes = [node('old')]) {
    const env = environment({ sources: [subs[0], source('old', { url })], nodes, cache: retryCache, flow: () => 'invalid quota' });
    const config = env.transform(await env.run());
    assert(!config.body.includes('quotaState') && !JSON.stringify(env.opts._res).includes('input.invalid'));
    return env;
  }
  const emptySource = await coldDownload(baseUrl, [node(reserveSource)]);
  assert.equal(emptySource.calls.length, 0); assert.equal(retryCache.size, 0);
  const cold = await coldDownload(baseUrl);
  assert.equal(cold.calls.length, 1); assert.equal(cold.cacheWrites.length, 1);
  const [marker] = cold.cacheWrites;
  assert.deepEqual(Object.keys(marker.value).sort(), ['failedAt', 'fingerprint']);
  assert.equal(marker.ttl, 60000); assert.equal(marker.value.fingerprint.length, 64);
  const suppressed = await coldDownload(baseUrl);
  assert.equal(suppressed.calls.length, 0); assert.equal(suppressed.cacheWrites.length, 0);
  assert.equal(suppressed.opts._res.headers['subscription-userinfo'], null);
  assert.equal((await coldDownload('https://changed.invalid/sub')).calls.length, 1);
  assert.equal((await coldDownload('https://changed.invalid/sub#' + encodeURIComponent(JSON.stringify({ flowHeaders: { Test: 'changed' } })))).calls.length, 1);
  assert.equal(retryCache.size, 1, 'one bounded failure slot per source');
  console.log('Cold quota retry window, request identity changes, node counts and source-level quota preview PASS');
  // Independent downloads share the same native ResourceCache singleton. Use real wall time
  // to model the slow airport and verify the exported body before the quota reply exists.
  const slowNames = ['old', 'new'];
  const seed = environment({ sources: [subs[1]], nodes: [node('old')], col: { ...candidate, subscriptions: ['old'] } });
  await seed.run();
  const shared = seed.realm.scriptResourceCache;
  for (const entry of seed.cache.values()) {
    entry.observedAt -= 3600000;
    entry.lastAttemptAt -= 3600000;
  }
  const requests = [];
  const slowStart = performance.now();
  const freshQuota = 'upload=7; download=8; total=2000';
  function slowQuota(url, ua, timeout) {
    requests.push({ url, timeout });
    return new Promise(resolve => setTimeout(resolve, 6600, freshQuota));
  }
  function slowExport(names) {
    return environment({ sharedResource: shared, sources: names.map(n => source(n)), nodes: names.map(n => node(n)),
      col: { ...candidate, subscriptions: names, subscriptionTags: [] }, raw, flow: slowQuota });
  }
  const warm = slowExport(['old']), firstDownload = slowExport(['new']);
  const warmStart = performance.now(), warmNodes = await warm.run(), warmMs = performance.now() - warmStart;
  const coldStart = performance.now(), coldNodes = await firstDownload.run(), coldMs = performance.now() - coldStart;
  assert(warmMs < 1000 && coldMs < 1000, 'export must finish well before the upstream reply');
  assert.equal(warm.opts._res.headers['subscription-userinfo'], quota);
  assert.equal(warm.opts._res.headers['x-substore-flow-state'], 'stale');
  assert.equal(firstDownload.opts._res.headers['x-substore-flow-state'], 'unavailable');
  const initialBodies = [warm.transform(warmNodes).body, firstDownload.transform(coldNodes).body];
  assert(initialBodies.every(body => YAML.parse(body).dns['proxy-server-nameserver-policy']));
  const repeated = slowExport(slowNames);
  assert.equal((await repeated.run()).length, 2);
  assert.equal(requests.length, 2, 'overlapping downloads must reuse both pending requests');
  assert(requests.every(r => r.timeout === 10000));
  const deadline = slowStart + 8500;
  while ([...seed.cache.values()].filter(e => e.flow === freshQuota).length !== 2 && performance.now() < deadline)
    await new Promise(resolve => setTimeout(resolve, 25));
  const refreshedMs = performance.now() - slowStart;
  for (const [i, n] of slowNames.entries()) {
    const after = slowExport([n]);
    const nodes = await after.run();
    assert.equal(after.opts._res.headers['x-substore-flow-state'], 'available');
    assert.equal(after.opts._res.headers['subscription-userinfo'], freshQuota);
    assert.equal(after.transform(nodes).body, initialBodies[i]);
  }
  assert.equal(requests.length, 2);
  console.log('Slow quota PASS (ms): stale export=' + Math.round(warmMs) + ', cold export=' + Math.round(coldMs) +
    ', both new quotas cached=' + Math.round(refreshedMs));

  // A delayed response for route A cannot replace a newer result for route B.
  const held = [];
  function heldRequest() { return new Promise(resolve => held.push(resolve)); }
  const slowA = environment({ sources: [source('old', { proxy: 'A' })], nodes: [node('old')],
    col: { ...candidate, subscriptions: ['old'] }, flow: heldRequest });
  await slowA.run();
  const fastB = environment({ sources: [source('old', { proxy: 'B' })], nodes: [node('old')],
    sharedResource: slowA.realm.scriptResourceCache, col: { ...candidate, subscriptions: ['old'] }, flow: () => secondQuota });
  await fastB.run();
  held[0](quota); await new Promise(resolve => setImmediate(resolve));
  await fastB.run();
  assert.equal(fastB.calls.length, 1);
  assert.equal(fastB.opts._res.headers['subscription-userinfo'], secondQuota);

  const many = Array.from({ length: 6 }, (_, i) => 'airport-' + i), delayed = [];
  const bounded = environment({ sources: many.map(n => source(n)), nodes: many.map(n => node(n)),
    col: { ...candidate, subscriptions: many, subscriptionTags: [] },
    flow: () => new Promise(resolve => delayed.push(resolve)) });
  const manyStart = performance.now();
  assert.equal((await bounded.run()).length, 6);
  assert(performance.now() - manyStart < 1000, 'cold wait budget is collection-wide');
  assert.equal(delayed.length, 4);
  assert.equal(bounded.cache.size, 0, 'pending or deferred is not a failure');
  delayed.forEach(resolve => resolve(quota)); await new Promise(resolve => setImmediate(resolve));
  await bounded.run();
  assert.equal(delayed.length, 6, 'released slots admit deferred sources on the next request');
  delayed.slice(4).forEach(resolve => resolve(undefined)); await new Promise(resolve => setImmediate(resolve));
  await bounded.run();
  assert.equal(delayed.length, 6, 'background failures preserve the cold retry interval');
  assert.equal(bounded.opts._res.headers['x-substore-flow-state'], 'partial');
  for (const [flow, state, sum] of [
    [() => 'upload=0; download=0; total=' + Number.MAX_SAFE_INTEGER, 'unavailable', null],
    [url => url.includes('old.invalid') ? quota : 'upload=bad; download=0; total=0', 'partial', quota],
    [() => { throw Error('offline'); }, 'unavailable', null],
    [() => 'upload=2; upload=bad; download=1; total=3', 'unavailable', null],
  ]) {
    const abnormal = environment({ raw, flow });
    const exported = YAML.parse(abnormal.transform(await abnormal.run()).body);
    assert.deepEqual(exported, result, 'quota failures preserve the entire node/DNS export');
    assert.equal(abnormal.opts._res.headers['x-substore-flow-state'], state);
    assert.equal(abnormal.opts._res.headers['subscription-userinfo'], sum);
  }
  const brokenCache = { get() { throw Error('cache read'); }, set() { throw Error('cache write'); } };
  const cacheFailure = environment({ raw, cache: brokenCache });
  assert.deepEqual(YAML.parse(cacheFailure.transform(await cacheFailure.run()).body), result);
  assert.equal(cacheFailure.opts._res.headers['x-substore-flow-state'], 'available');
  const hiddenRoute = environment({ cache: e.cache, flow: () => undefined });
  hiddenRoute.realm.require = name => { if (name === 'process') throw Error('hidden'); return crypto; };
  await hiddenRoute.run();
  assert.equal(hiddenRoute.opts._res.headers['subscription-userinfo'], null);
  assert.equal(hiddenRoute.calls.length, 2);
  assert.equal(hiddenRoute.cacheWrites.length, 0);
  console.log('Missing eligible sources, proxy-bound cold/warm quota, malformed or overflowing totals and cache failures preserve node/DNS exports PASS');
  const us = environment({ nodes: [node(reserveSource, '美国 01'), node('old', '美国 01'), node('new', '美国 01')], raw });
  const usNodes = await us.run(), nodeConfig = YAML.parse(us.transform(usNodes).body);
  for (const file of ['防DNS泄露-国内版.js', '防DNS泄露-国外版.js']) {
    const realm = vm.createContext({ config: clone(nodeConfig) });
    vm.runInContext(fs.readFileSync(path.join(profileRoot, file), 'utf8'), realm, { timeout: 1000 });
    const config = clone(vm.runInContext('main(config)', realm, { timeout: 1000 }));
    const groups = Object.fromEntries(config['proxy-groups'].map(g => [g.name, g]));
    const matches = (group, name) => new RegExp((group.filter || '.*').replace(/^\(\?i\)/, ''), 'i').test(name) &&
      !new RegExp((group['exclude-filter'] || '(?!)').replace(/^\(\?i\)/, ''), 'i').test(name);
    assert.equal(groups['自动选择'].type, 'fallback');
    assert.equal(groups['自动选择'].proxies, undefined);
    assert(matches(groups['自动选择'], usNodes[0].name));
    assert(usNodes[0].name.startsWith('🛟【' + reserveLabel + '】'));
    assert.deepEqual(usNodes.map(p => p.name).sort().slice(-1), [usNodes[0].name]);
    assert(matches(groups['美国-AI-自动'], usNodes[0].name));
    assert.equal(groups['美国-自动'].type, 'url-test');
    assert.notEqual(groups['美国-自动'].url, groups['美国-AI-自动'].url);
    assert(matches(groups['美国-AI-自动'], usNodes[2].name));
    assert.deepEqual(config.dns['proxy-server-nameserver-policy'], nodeConfig.dns['proxy-server-nameserver-policy']);
    assert.equal(config.proxies.length, usNodes.length);
  }
  console.log('Both public JS overrides: regional and AI probes / reserve AI eligibility / dedicated DNS preservation PASS');
  console.log('Verified processor SHA256 operator=' + sha(scripts.operator) + ' response=' + sha(scripts.response));
  console.log('Unified intake PASS: tag-added source / legacy references / names and capabilities / isolated aliases and exact DNS / non-YAML / quota exclusion, unknown, stale, expiry, fingerprint / atomic refusal');
  return { candidate, environment, node, subs, scripts, quota, rolloutExport: YAML.parse(lateSource.transform(lateNodes).body) };
}

module.exports = { runUnifiedChecks };

if (require.main === module) {
  runUnifiedChecks({
    intake: require('../../maintenance/sub-store-unified.cjs'),
    settings: { excludeFlowSources: ['reserve'], countAllCollections: ['sample-reserve'] },
    profileRoot: path.resolve(__dirname, '../..'),
  }).catch(error => { console.error(error.stack); process.exitCode = 1; });
}
