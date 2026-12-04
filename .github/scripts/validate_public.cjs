'use strict';
const assert = require('node:assert/strict');
const { read, parse, evaluate, renderProfiles } = require('./build_profiles.cjs');
const { routerConfig, renderRouterOverrides } = require('./build_router_profiles.cjs');

const { tuneMihomo } = require('./tune_mihomo.cjs');

function checkLegacyGroups(config) {
  const before = structuredClone(config);
  const name = '日本-自动', groups = before['proxy-groups'];
  const index = groups.findIndex(g => g.name === name);
  const region = groups[index];
  assert.equal(region.type, 'url-test');
  // This label comes from an earlier profile and can differ from today's reserve label.
  const label = '旧-来源', marker = '【' + label + '】';
  const primary = name + '-常用', reserve = name + '-' + label + '兜底';
  const base = (region['exclude-filter'] || '').replace(/^\(\?i\)/, '');
  const exclude = term => '(?i)(?:' + (base ? base + '|' : '') + term + ')';
  groups[index] = { name, type: 'fallback', proxies: [primary, reserve] };
  if (Object.hasOwn(region, 'hidden')) groups[index].hidden = region.hidden;
  groups.push({ ...region, name: primary, hidden: true, 'exclude-filter': exclude(marker) },
    { ...region, name: reserve, hidden: true, 'exclude-filter': exclude('^(?!.*' + marker + ')') });
  const broken = structuredClone(before);
  broken['proxy-groups'].pop();
  assert.throws(() => tuneMihomo(broken), /兜底结构不完整/);
  assert.deepEqual(tuneMihomo(before), tuneMihomo(structuredClone(config)));

  const custom = structuredClone(config);
  const fallback = { name: '自选', type: 'fallback', proxies: ['自选-常用', '自选-其他兜底'] };
  custom['proxy-groups'].push(fallback);
  assert.deepEqual(tuneMihomo(custom)['proxy-groups'].find(g => g.name === '自选'), fallback);
}

for (const profile of renderProfiles()) {
  const { stem, environment, config } = profile;
  checkLegacyGroups(config);
  const input = {
    proxies: [{ name: 'sample', type: 'ss', server: 'edge.example', port: 443, udp: false }],
    hosts: { 'edge.example': 'relay.example' }, tun: { enable: false }, dns: { listen: '127.0.0.1:1053' },
  };
  const output = evaluate(read(stem + '.js'), input);
  assert.equal(output.proxies[0].server, 'relay.example');
  assert.equal(output.proxies[0].udp, false);
  assert.equal(output.tun.enable, false);
  assert.equal(output.dns.listen, input.dns.listen);
  const script = read(stem + '.js');
  const resolver = 'https://resolver.example.test:8443/dns-query';
  const policy = { 'relay.example': ['tls://resolver.example.test:853#DIRECT'] };
  const raw = { ...input, dns: { ...input.dns, 'proxy-server-nameserver': [resolver],
    'proxy-server-nameserver-policy': policy } };
  const direct = evaluate(script, raw);
  assert.deepEqual(direct.dns['proxy-server-nameserver'], [resolver + '#DIRECT']);
  assert.deepEqual(direct.dns['proxy-server-nameserver-policy'], policy);
  assert.deepEqual(direct.dns['nameserver-policy'], config.dns['nameserver-policy']);
  assert.deepEqual(evaluate(script, direct), direct);
  for (const defaults of [[], ['udp://127.0.0.1:7874', 'udp://10.0.0.1:53', 'tls://[::1]:853'],
    ['https://resolver.example.test/dns-query#removed-group', 'ftp://resolver.example.test'],
    ['https://1.1.1.1/dns-query#DIRECT', 'https://doh.pub/dns-query#DIRECT']]) {
    const fallback = evaluate(script, { ...input, dns: { 'proxy-server-nameserver': defaults } });
    assert.deepEqual(fallback.dns['proxy-server-nameserver'], config.dns['proxy-server-nameserver']);
  }
  assert.deepEqual(output.rules, parse(read(stem + '.yaml')).rules);
  assert(config.rules.includes('RULE-SET,openai,AI'));
  assert(config.dns['nameserver-policy']['rule-set:openai'].every(url => url.endsWith('#AI')));
  const groups = new Map(config['proxy-groups'].map(g => [g.name, g]));
  assert.equal(groups.get('节点选择').proxies[0], environment === '国内' ? '自动选择' : 'DIRECT');
  assert.equal(groups.get('AI').proxies[0], '美国-AI-自动');
  const router = routerConfig(config);
  assert.deepEqual(parse(read('防DNS泄露-路由器-' + environment + '版.yaml')), router);
  for (const key of ['proxies', 'hosts', 'tun', 'secret', 'ipv6']) assert(!Object.hasOwn(router, key));
  assert(!router.rules.some(rule => /(?:^|[,(])PROCESS-/.test(rule)));
  const [{ content }] = renderRouterOverrides([profile]);
  assert(content.includes('[YAML]\n'));
  const native = parse(content.split('[YAML]\n')[1]);
  assert.deepEqual(native['rules!'], router.rules);
  assert.deepEqual(native.dns['nameserver-policy!'], router.dns['nameserver-policy']);
  assert.deepEqual(native['proxy-groups!'], router['proxy-groups']);
}
console.log('Both regions: DNS, rule selection, JS merge, OpenClash fields and native YAML operators passed.');
