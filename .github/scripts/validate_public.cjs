'use strict';
const assert = require('node:assert/strict');
const { read, parse, evaluate, renderProfiles } = require('./build_profiles.cjs');
const { routerConfig, renderRouterOverrides } = require('./build_router_profiles.cjs');

for (const profile of renderProfiles()) {
  const { stem, environment, config } = profile;
  const input = {
    proxies: [{ name: 'sample', type: 'ss', server: 'edge.example', port: 443, udp: false }],
    hosts: { 'edge.example': 'relay.example' }, tun: { enable: false }, dns: { listen: '127.0.0.1:1053' },
  };
  const output = evaluate(read(stem + '.js'), input);
  assert.equal(output.proxies[0].server, 'relay.example');
  assert.equal(output.proxies[0].udp, false);
  assert.equal(output.tun.enable, false);
  assert.equal(output.dns.listen, input.dns.listen);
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
