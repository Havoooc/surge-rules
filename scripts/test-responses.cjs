const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
function run(file, url, body, argument = '') {
  const calls = [];
  vm.runInNewContext(fs.readFileSync(`${__dirname}/${file}`, 'utf8'), {
    $request: { url }, $response: { body }, $argument: argument,
    $done: value => calls.push(JSON.parse(JSON.stringify(value))),
    $httpClient: { get: (_, callback) => callback('failed https://example.invalid/?token=secret', null) },
  }, { timeout: 1000 });
  assert.equal(calls.length, 1, `${file}: exactly one completion`);
  return calls[0];
}
const amap = 'https://m5.amap.com/ws/valueadded/alimama/splash_screen';
for (const body of ['', '<html>error</html>', '{', '{"data":{"ad":[{}]}}']) run('amap-adblock.js', amap, body);
const ad = {data:{ad:[{set:{setting:{display_time:5}},creative:[{start_time:0,end_time:9}]}]}};
assert.equal(JSON.parse(run('amap-adblock.js', amap, JSON.stringify(ad)).body).data.ad[0].set.setting.display_time, 0);
const order = {order:{promotion:{discount:10}},items:[{sku:'normal',adId:0}]};
assert.deepEqual(run('jd-adblock.js', 'https://api.m.jd.com/client.action?functionId=myOrderInfo', JSON.stringify(order)), {});
const home = {data:{splashAd:[1],normal:[{adId:0}],promotion:{discount:10}}};
const cleaned = JSON.parse(run('jd-adblock.js', 'https://api.m.jd.com/client.action?functionId=getTabHomeInfo', JSON.stringify(home)).body);
assert.equal(cleaned.data.splashAd, undefined);
assert.deepEqual(cleaned.data.normal, home.data.normal);
assert.deepEqual(cleaned.data.promotion, home.data.promotion);

async function runNetworkInfoCase({ name, argument = 'NOTIFY=1&RTT=0&ISP=1&GROUP-STATUS=1&PROXY-POLICY=AUTO', routes, httpApi, initialStore = {} }) {
  let resolveDone;
  const donePromise = new Promise(r => { resolveDone = r; });
  const store = { ...initialStore };
  const notifications = [];
  let lastProbeUrl = '';
  const context = {
    URL,
    setTimeout,
    clearTimeout,
    $argument: argument,
    $network: { wifi: { ssid: 'HomeWiFi' }, v4: { primaryAddress: '192.168.5.110', primaryInterface: 'en0' } },
    $persistentStore: {
      read: k => store[k] || null,
      write: (v, k) => { store[k] = String(v); }
    },
    $notification: {
      post: (t, sub, body) => notifications.push({ t, sub, body })
    },
    $httpClient: {
      get: (opts, cb) => {
        const u = typeof opts === 'string' ? opts : opts.url;
        if (u.includes('surge_probe=')) lastProbeUrl = u;
        const match = routes.find(([prefix]) => u.startsWith(prefix));
        if (!match) return cb('unmatched ' + u, null, null);
        const res = match[1](u, opts);
        if (res.err) return cb(res.err, null, null);
        cb(null, { status: res.status || 200 }, typeof res.body === 'string' ? res.body : JSON.stringify(res.body));
      }
    },
    $httpAPI: (method, path, body, cb) => cb(httpApi(path, lastProbeUrl)),
    $done: val => resolveDone(val)
  };
  vm.runInNewContext(fs.readFileSync(`${__dirname}/network-info.js`, 'utf8'), context, { timeout: 1000 });
  const result = await donePromise;
  if (!argument.includes('TYPE=EVENT')) {
    assert.ok(result && typeof result.content === 'string', `${name}: missing content`);
    assert.ok(!/\b\d{1,3}(?:\.\d{1,3}){3}\b/.test(result.content), `${name}: leaked IPv4 in panel content: ${result.content}`);
  } else {
    for (const n of notifications) {
      assert.ok(!/\b\d{1,3}(?:\.\d{1,3}){3}\b/.test(`${n.t}\n${n.sub}\n${n.body}`), `${name}: leaked IPv4 in notification`);
    }
  }
  return { result, notifications, store };
}

(async () => {
  const wgCase = await runNetworkInfoCase({
    name: 'wireguard-landing',
    routes: [
      ['https://dashi.163.com/', () => ({ body: { result: { ip: '1.2.3.4', country: '中国', province: '浙江省', city: '杭州市', isp: 'China Mobile' } } })],
      ['https://ipwho.is/', () => ({ body: { success: true, ip: '38.134.116.196', country_code: 'US', country: '美国', region: '加利福尼亚州', city: '洛杉矶', connection: { asn: 174, org: 'BBH Fiber', isp: 'Cogent Communications, LLC' } } })]
    ],
    httpApi: (path, probeUrl) => {
      if (path === '/v1/requests/recent') {
        return {
          requests: [{
            URL: probeUrl,
            policyName: '🇺🇸 美国落地',
            notes: [
              '23:13:08 [Rule] Policy decision path: 🚀 日常代理 -> 🇺🇸 美国落地',
              '23:13:08 [Connector] Set up connection #0 via 🇺🇸 Nosla｜美西落地'
            ]
          }]
        };
      }
      if (path === '/v1/policy_groups') {
        return {
          '🚀 日常代理': [{ name: '🇺🇸 美国落地', typeDescription: 'Smart 策略组' }],
          '🤖 AI 服务': [{ name: '🇺🇸 美国落地', typeDescription: 'Smart 策略组' }],
          '🇺🇸 美国落地': [{ name: '🇺🇸 Nosla｜美西落地', typeDescription: 'Snell' }, { name: '🇺🇸 Vmiss｜美西落地', typeDescription: 'AnyTLS' }]
        };
      }
      if (path.startsWith('/v1/policy_groups/select')) return { policy: '🇺🇸 美国落地' };
      return null;
    }
  });
  assert.equal(wgCase.result.title, '🌐 网络信息');
  assert.match(wgCase.result.content, /🇺🇸 落地：加州 洛杉矶 · Cogent \(AS174\)/);
  assert.match(wgCase.result.content, /🚀 节点：Nosla ➔ 美西落地/);
  assert.doesNotMatch(wgCase.result.content, /无线网络|Snell|BBH Fiber|📡 接入|🤖 分流/);

  const fallbackCase = await runNetworkInfoCase({
    name: 'ipsb-fallback-us-direct',
    routes: [
      ['https://dashi.163.com/', () => ({ body: { result: { ip: '1.2.3.4', country: '中国', province: '浙江省', city: '杭州市', isp: 'China Mobile' } } })],
      ['https://ipwho.is/', () => ({ err: 'timeout' })],
      ['https://api.ip.sb/geoip', () => ({ body: { ip: '179.255.145.43', country_code: 'US', country: 'United States', region: 'California', city: 'Los Angeles', organization: 'DMIT Cloud Services', asn: 906 } })]
    ],
    httpApi: (path, probeUrl) => {
      if (path === '/v1/requests/recent') {
        return {
          requests: [{
            URL: probeUrl,
            policyName: '🇺🇸 美国直连',
            notes: [
              '23:13:08 [Rule] Policy decision path: 🚀 日常代理 -> 🇺🇸 美国直连',
              '23:13:08 [Connector] Set up connection #0 via 🇺🇸 DMIT｜直连'
            ]
          }]
        };
      }
      if (path === '/v1/policy_groups') {
        return {
          '🚀 日常代理': [{ name: '🇺🇸 美国直连', typeDescription: 'Smart 策略组' }],
          '🤖 AI 服务': [{ name: '🇺🇸 美国落地', typeDescription: 'Smart 策略组' }],
          '🇺🇸 美国直连': [{ name: '🇺🇸 DMIT｜直连', typeDescription: 'VLESS' }]
        };
      }
      if (path.startsWith('/v1/policy_groups/select')) return { policy: '🇺🇸 美国落地' };
      return null;
    }
  });
  assert.match(fallbackCase.result.content, /🇺🇸 代理：加州 洛杉矶 · DMIT \(AS906\)/);
  assert.match(fallbackCase.result.content, /🚀 节点：🇺🇸 DMIT｜直连$/m);
  assert.match(fallbackCase.result.content, /🤖 分流：AI → 美国落地/);

  const eventCase = await runNetworkInfoCase({
    name: 'network-changed-event',
    argument: 'TYPE=EVENT&NOTIFY=1&RTT=0&ISP=1&GROUP-STATUS=1&PROXY-POLICY=AUTO',
    initialStore: {
      network_info_last_state: JSON.stringify({
        ssid: '',
        interface: 'pdp_ip0',
        directIP: '9.9.9.9',
        proxyIP: '38.134.116.196',
        proxyASN: '174',
        relay: 'Nosla ➔ 美西落地',
        policy: '🇺🇸 Nosla｜美西落地'
      })
    },
    routes: [
      ['https://dashi.163.com/', () => ({ body: { result: { ip: '1.2.3.4', country: '中国', province: '浙江省', city: '杭州市', isp: 'China Mobile' } } })],
      ['https://ipwho.is/', () => ({ body: { success: true, ip: '38.134.116.196', country_code: 'US', country: '美国', region: '加利福尼亚州', city: '洛杉矶', connection: { asn: 174, org: 'BBH Fiber', isp: 'Cogent Communications, LLC' } } })]
    ],
    httpApi: (path, probeUrl) => {
      if (path === '/v1/requests/recent') {
        return {
          requests: [{
            URL: probeUrl,
            policyName: '🇺🇸 美国落地',
            notes: [
              '23:13:08 [Rule] Policy decision path: 🚀 日常代理 -> 🇺🇸 美国落地',
              '23:13:08 [Connector] Set up connection #0 via 🇺🇸 Vmiss｜美西落地'
            ]
          }]
        };
      }
      if (path === '/v1/policy_groups') {
        return {
          '🚀 日常代理': [{ name: '🇺🇸 美国落地', typeDescription: 'Smart 策略组' }],
          '🤖 AI 服务': [{ name: '🇺🇸 美国落地', typeDescription: 'Smart 策略组' }],
          '🇺🇸 美国落地': [{ name: '🇺🇸 Nosla｜美西落地', typeDescription: 'Snell' }, { name: '🇺🇸 Vmiss｜美西落地', typeDescription: 'AnyTLS' }]
        };
      }
      if (path.startsWith('/v1/policy_groups/select')) return { policy: '🇺🇸 美国落地' };
      return null;
    }
  });
  assert.equal(eventCase.notifications.length, 1);
  assert.match(eventCase.notifications[0].sub, /Vmiss ➔ 美西落地/);
  assert.match(eventCase.notifications[0].body, /落地：加州 洛杉矶 · Cogent \(AS174\)/);

  console.log('Response regression checks passed');
})().catch(err => {
  console.error(err);
  process.exit(1);
});
