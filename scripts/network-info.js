/**
 * 网络信息面板 (Surge 5 深度定制重构版)
 * 简洁显示网络环境、国内直连、中转/WireGuard 落地拓扑、代理出口与运营商、分流策略与实际节点。
 * 支持网络变动后台提醒（Event: network-changed）。
 *
 * 原作者: @xream @keywos
 * 重构优化: Havoooc (无 IP 展示、中转+落地拓扑识别、中文化地理与 ASN 摘要、双源容灾、网络切换通知)
 */

const DEFAULT_ARGS = {
  NOTIFY: '1',          // 1: 网络状态切换时发送通知 (默认); 0: 关闭
  RTT: '0',             // 1: 测速显示往返延迟; 0: 不测速 (默认)
  ISP: '1',             // 1: 显示代理/落地运营商与 ASN (默认); 0: 关闭
  'GROUP-STATUS': '1',  // 1: 显示策略路径与 AI 分流组状态 (默认); 0: 关闭
  'PROXY-POLICY': 'AUTO',
  ICON: 'globe.asia.australia',
  'ICON-COLOR': '#007AFF'
};

// 解析 $argument 键值对参数
let arg = { ...DEFAULT_ARGS };
if (typeof $argument !== 'undefined' && $argument) {
  $argument.split('&').forEach(pair => {
    const idx = pair.indexOf('=');
    if (idx !== -1) {
      const k = pair.substring(0, idx).trim();
      const v = pair.substring(idx + 1).trim();
      try {
        arg[k] = decodeURIComponent(v);
      } catch (e) {
        arg[k] = v;
      }
    }
  });
}

const showRTT = arg.RTT === '1';
const showISP = arg.ISP !== '0';
const showGroupStatus = arg['GROUP-STATUS'] !== '0';
const proxyPolicy = arg['PROXY-POLICY'] && arg['PROXY-POLICY'].toUpperCase() !== 'AUTO'
  ? arg['PROXY-POLICY']
  : '';
const isEvent = typeof $argument !== 'undefined' && arg.TYPE === 'EVENT';

// 基础网络请求封装
function httpGet(options) {
  return new Promise((resolve) => {
    const opts = typeof options === 'string' ? { url: options } : options;
    opts.timeout = opts.timeout || 3;
    $httpClient.get(opts, (err, resp, data) => {
      if (err) return resolve({ error: err });
      resolve({ response: resp, body: data, statusCode: resp ? resp.status : 0 });
    });
  });
}

// 延迟测速基础函数
function testRTT(url, timeout = 2.5, policy) {
  const start = Date.now();
  return new Promise((resolve) => {
    const options = { url, timeout };
    if (policy) options.policy = policy;
    $httpClient.get(options, (err) => {
      if (err) return resolve(null);
      resolve(Date.now() - start);
    });
  });
}

// 双通道国内延迟测速：百度优先，华为 204 备选
async function getDomesticRTT() {
  const rtt = await testRTT('https://www.baidu.com', 2, 'DIRECT');
  if (rtt !== null) return rtt;
  return await testRTT('https://connectivitycheck.platform.hicloud.com/generate_204', 2, 'DIRECT');
}

// 双通道国外/节点延迟测速：Cloudflare 204 优先，Google 204 备选
async function getNodeRTT(policy) {
  const rtt = await testRTT('https://cp.cloudflare.com/generate_204', 2.5, policy);
  if (rtt !== null) return rtt;
  return await testRTT('https://www.google.com/generate_204', 2.5, policy);
}

// 延迟健康指示灯
function getHealthDot(ms) {
  if (ms === null || ms === undefined) return '❌';
  if (ms < 100) return '🟢';
  if (ms <= 250) return '🟡';
  return '🔴';
}

// 地区名称智能去重格式化（如避免直辖市出现“北京 北京”）
function formatLoc(p, c) {
  const prov = (p || '').replace(/省|市/g, '').trim();
  const city = (c || '').replace(/省|市/g, '').trim();
  if (!prov) return city;
  if (!city || prov === city) return prov;
  return `${prov} ${city}`;
}

const GEO_ZH = {
  'united states': '美国', 'us': '美国',
  'california': '加州', '加利福尼亚州': '加州', '加利福尼亞州': '加州',
  'los angeles': '洛杉矶', '洛杉磯': '洛杉矶',
  'san jose': '圣何塞', '聖荷西': '圣何塞', '聖何塞': '圣何塞',
  'santa clara': '圣克拉拉', 'silicon valley': '硅谷', 'san francisco': '旧金山', '舊金山': '旧金山',
  'seattle': '西雅图', '西雅圖': '西雅图', 'washington': '华盛顿州',
  'new york': '纽约', '紐約': '纽约', 'dallas': '达拉斯', '達拉斯': '达拉斯',
  'nevada': '内华达', 'las vegas': '拉斯维加斯', 'utah': '犹他', 'salt lake city': '盐湖城',
  'virginia': '弗吉尼亚', 'ashburn': '阿什本', 'oregon': '俄勒冈',
  'japan': '日本', 'jp': '日本', 'tokyo': '东京', 'tokyo-to': '东京', '東京都': '东京', '东京都': '东京',
  'osaka': '大阪', '大阪府': '大阪', 'kyoto': '京都', '京都府': '京都',
  'singapore': '新加坡', 'sg': '新加坡',
  'hong kong': '香港', 'hk': '香港',
  'taiwan': '台湾', 'tw': '台湾', '台灣': '台湾', '臺灣': '台湾', 'taipei': '台北', '臺北': '台北',
  'south korea': '韩国', 'kr': '韩国', 'seoul': '首尔',
  'germany': '德国', 'de': '德国', 'frankfurt': '法兰克福',
  'united kingdom': '英国', 'gb': '英国', 'london': '伦敦',
  'netherlands': '荷兰', 'nl': '荷兰', 'amsterdam': '阿姆斯特丹',
  'canada': '加拿大', 'ca': '加拿大', 'toronto': '多伦多', 'vancouver': '温哥华',
  'australia': '澳大利亚', 'au': '澳大利亚', 'sydney': '悉尼'
};

// 这些国家/地区已有国旗直观表明归属，有省/市信息时可省略国家名，让手机端单行更清爽
const REDUNDANT_COUNTRY_NAMES = new Set(['美国', '日本', '中国', '香港', '台湾', '新加坡', '韩国']);

function toChineseGeo(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  const mapped = GEO_ZH[text] || GEO_ZH[text.toLowerCase()];
  if (mapped) return mapped;
  return text;
}

function formatDetailedLoc(country, region, city) {
  const normCountry = toChineseGeo(country);
  const locParts = [region, city]
    .map(toChineseGeo)
    .filter(Boolean)
    .filter((value, index, arr) => arr.indexOf(value) === index);

  if (locParts.length > 0 && REDUNDANT_COUNTRY_NAMES.has(normCountry)) {
    return locParts.filter(v => v !== normCountry).join(' ') || normCountry;
  }

  const all = [normCountry, ...locParts].filter(Boolean);
  return all.filter((value, index) => all.indexOf(value) === index).join(' ');
}

function cleanProxyISP(org, isp, asn) {
  const tidy = (s) => String(s || '')
    .replace(/(?:,\s*|\s+)(?:LLC|INC\.?|Incorporated|Corporation|Corp\.?|Limited|Ltd\.?|Co\.?,?\s*Ltd\.?|GmbH|S\.A\.|B\.V\.)$/ig, '')
    .replace(/\s+(?:Communications|Cloud Services)$/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  const cleanIsp = tidy(isp);
  const cleanOrg = tidy(org);
  const label = cleanIsp || (/^private customer$/i.test(cleanOrg) ? '' : cleanOrg);
  if (!label && !asn) return '';
  if (!label) return `AS${asn}`;
  return asn ? `${label} (AS${asn})` : label;
}

function formatAccessType(ssid, radio, primaryInterface) {
  if (ssid) return '无线网络';
  const value = String(radio || '').toUpperCase();
  if (value.includes('5G')) return '第五代移动网络';
  if (value.includes('LTE') || value.includes('4G')) return '第四代移动网络';
  if (value.includes('3G')) return '第三代移动网络';
  if (primaryInterface) return '有线网络';
  return '蜂窝网络';
}

// 国旗 Emoji 转换
function getFlag(countryCode) {
  if (!countryCode || typeof countryCode !== 'string') return '🌐';
  try {
    const upper = countryCode.toUpperCase();
    if (upper === 'TW') return '🇨🇳';
    const codePoints = upper.split('').map(c => 127397 + c.charCodeAt(0));
    return String.fromCodePoint(...codePoints);
  } catch (e) {
    return '🌐';
  }
}

// 国内直连运营商名称精简，仅用于直连行。
function cleanDomesticISP(isp) {
  if (!isp) return '';
  const source = String(isp);
  const mappings = [
    [/China Telecom|中国电信|电信/i, '中国电信'],
    [/China Mobile|中国移动|移动/i, '中国移动'],
    [/China Unicom|中国联通|联通/i, '中国联通'],
    [/China Broadnet|中国广电|广电/i, '中国广电'],
    [/Tencent|腾讯/i, '腾讯云'],
    [/Alibaba|Aliyun|阿里/i, '阿里云'],
    [/Huawei|华为/i, '华为云'],
    [/Baidu|百度/i, '百度云']
  ];
  const matched = mappings.find(([pattern]) => pattern.test(source));
  if (matched) return matched[1];
  const chinese = source.match(/[\u3400-\u9fff]+/g);
  return chinese ? chinese.join('') : '';
}

// 获取国内直连出口信息（网易接口 + B站移动端接口容灾，包含运营商）
async function getDomesticInfo() {
  try {
    const res = await httpGet({
      url: 'https://dashi.163.com/fgw/mailsrv-ipdetail/detail',
      policy: 'DIRECT',
      headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)' }
    });
    if (res.body) {
      const json = JSON.parse(res.body);
      const r = json.result;
      if (r && r.ip) {
        return {
          ip: r.ip,
          country: r.country || '中国',
          province: (r.province || '').replace('省', ''),
          city: (r.city || '').replace('市', ''),
          isp: cleanDomesticISP(r.isp || r.org || '')
        };
      }
    }
  } catch (e) {}

  try {
    const res = await httpGet({
      url: 'https://api.live.bilibili.com/ip_service/v1/ip_service/get_ip_addr',
      policy: 'DIRECT',
      headers: { 'User-Agent': 'bili-universal/65100300' }
    });
    if (res.body) {
      const json = JSON.parse(res.body);
      const d = json.data;
      if (d && d.addr) {
        return {
          ip: d.addr,
          country: d.country || '中国',
          province: (d.province || '').replace('省', ''),
          city: (d.city || '').replace('市', ''),
          isp: cleanDomesticISP(d.isp || d.operator || '')
        };
      }
    }
  } catch (e) {}

  return null;
}

// 获取代理出口信息；唯一探测标识用于精确匹配本次 Surge 请求记录。
async function getProxyInfo(probeToken, policy) {
  const tokenParam = encodeURIComponent(probeToken);
  const headers = { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)' };

  try {
    const options = {
      url: `https://ipwho.is/?lang=zh-CN&surge_probe=${tokenParam}`,
      headers
    };
    if (policy) options.policy = policy;
    const res = await httpGet(options);
    if (res.body) {
      const json = JSON.parse(res.body);
      if (json.success !== false && json.ip) {
        const conn = json.connection || {};
        return {
          ip: json.ip,
          countryCode: json.country_code,
          country: json.country || '',
          region: json.region || '',
          city: json.city || '',
          org: conn.org || '',
          isp: conn.isp || '',
          asn: conn.asn || ''
        };
      }
    }
  } catch (e) {}

  // 主源超时或限流时自动回退 ip.sb，同样携带 surge_probe 以便反查实际节点
  try {
    const options = {
      url: `https://api.ip.sb/geoip?surge_probe=${tokenParam}`,
      headers
    };
    if (policy) options.policy = policy;
    const res = await httpGet(options);
    if (res.body) {
      const json = JSON.parse(res.body);
      if (json.ip) {
        return {
          ip: json.ip,
          countryCode: json.country_code,
          country: json.country || '',
          region: json.region || '',
          city: json.city || '',
          org: json.organization || '',
          isp: json.isp || json.asn_organization || '',
          asn: json.asn || ''
        };
      }
    }
  } catch (e) {}

  return null;
}

function extractRouteDetails(request) {
  if (!request) return { policy: '', relay: '', decisionPath: [] };
  const notes = Array.isArray(request.notes) ? request.notes.map(String) : [];

  let setUpVia = '';
  let underlyingVia = '';
  let hasUnderlying = false;
  let decisionPath = [];

  for (let i = 0; i < notes.length; i++) {
    const line = notes[i];
    if (/Use underlying proxy:/i.test(line)) hasUnderlying = true;
    const underlyingMatch = line.match(/Underlying proxy connection to (.+?) established$/i);
    if (underlyingMatch && underlyingMatch[1]) {
      hasUnderlying = true;
      underlyingVia = underlyingMatch[1].trim();
    }
    const viaMatch = line.match(/Set up connection #\d+ via (.+)$/i);
    if (viaMatch && viaMatch[1]) setUpVia = viaMatch[1].trim();
    const pathMatch = line.match(/Policy decision path:\s*(.+)$/i);
    if (pathMatch && pathMatch[1]) {
      decisionPath = pathMatch[1].split('->').map(s => s.trim()).filter(Boolean);
    }
  }

  const decisionLeaf = decisionPath.length > 0 ? decisionPath[decisionPath.length - 1] : '';
  const explicit = request.policyRealName ||
                   request.finalPolicyName ||
                   request.actualPolicyName ||
                   request.selectedPolicyName;

  if (hasUnderlying) {
    const policy = explicit || decisionLeaf || request.policyName || setUpVia || '';
    const relayCandidate = underlyingVia || setUpVia;
    const relay = relayCandidate && relayCandidate !== policy ? relayCandidate : '';
    return { policy, relay, decisionPath };
  }

  return {
    policy: explicit || setUpVia || decisionLeaf || request.policyName || '',
    relay: '',
    decisionPath
  };
}

function httpApiGet(path, timeoutMs = 800) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    if (typeof $httpAPI === 'undefined') return finish(null);
    setTimeout(() => finish(null), timeoutMs);
    try {
      $httpAPI('GET', path, null, (res) => finish(res || null));
    } catch (e) {
      finish(null);
    }
  });
}

// 精确匹配本次探测请求；内部接口无响应时在 1.2 秒后降级。
async function getRecentPolicy(probeToken) {
  const res = await httpApiGet('/v1/requests/recent', 1200);
  try {
    const reqs = (res && res.requests) || [];
    const proxyReq = reqs.find(r => String(r.URL || '').includes(probeToken));
    if (proxyReq) return extractRouteDetails(proxyReq);
  } catch (e) {}
  return { policy: '', relay: '', decisionPath: [] };
}

// 仅提取各叶节点的协议类型及主要策略组当前选中状态，不泄露任何节点地址或凭据
async function getPolicyTopology(decisionPath) {
  const groupsRes = await httpApiGet('/v1/policy_groups', 800);
  const protoMap = {};
  if (!groupsRes || typeof groupsRes !== 'object') {
    return { protoMap, groupBadges: [] };
  }

  const groupNames = Object.keys(groupsRes);
  for (let i = 0; i < groupNames.length; i++) {
    const items = groupsRes[groupNames[i]];
    if (!Array.isArray(items)) continue;
    for (let j = 0; j < items.length; j++) {
      const item = items[j];
      if (!item || !item.name || !item.typeDescription) continue;
      const t = String(item.typeDescription).trim();
      if (!/策略组|Policy Group|Smart|Select|URL-Test|Fallback|Load-Balance/i.test(t)) {
        protoMap[item.name] = t;
      }
    }
  }

  let aiDivergeBadge = '';
  if (showGroupStatus) {
    const cleanGroup = (name) => String(name || '')
      .replace(/^[\u{1F1E6}-\u{1F1FF}]{2}\s*/u, '')
      .replace(/^[^\u4e00-\u9fffA-Za-z0-9]+\s*/u, '')
      .replace(/代理|服务/g, '')
      .trim();

    const activeTarget = Array.isArray(decisionPath) && decisionPath.length > 0
      ? cleanGroup(decisionPath[decisionPath.length - 1])
      : '';

    const aiGroup = groupNames.find(name => /(?:^|\s)AI(?:\s|$)|AI\s*服务/i.test(name));
    if (aiGroup && (!Array.isArray(decisionPath) || decisionPath[0] !== aiGroup)) {
      const sel = await httpApiGet('/v1/policy_groups/select?group_name=' + encodeURIComponent(aiGroup), 600);
      const aiTarget = sel && sel.policy ? cleanGroup(sel.policy) : '';
      // 仅当 AI 分流落向的策略组与当前主出口组不同时提示，避免常规情况下上下重复
      if (aiTarget && activeTarget && aiTarget !== activeTarget) {
        aiDivergeBadge = `AI → ${aiTarget}`;
      }
    }
  }

  return { protoMap, aiDivergeBadge };
}

// 识别中转 + WireGuard 落地命名语义（例: "🇺🇸 DMIT｜美西落地" -> "DMIT ➔ 美西落地"）
function parseNodeTopology(policyName) {
  const cleanName = String(policyName || '')
    .replace(/^[\u{1F1E6}-\u{1F1FF}]{2}\s*/u, '')
    .trim();
  const sepMatch = cleanName.split(/[｜|]/).map(s => s.trim()).filter(Boolean);

  if (sepMatch.length >= 2 && /落地/.test(sepMatch[1])) {
    return {
      isLanding: true,
      relayLabel: sepMatch[0],
      landingRole: sepMatch[1],
      relaySummary: `${sepMatch[0]} ➔ ${sepMatch[1]}`
    };
  }

  return {
    isLanding: false,
    relayLabel: '',
    landingRole: '',
    relaySummary: ''
  };
}

// 主流程
!(async () => {
  // 1. 获取本地网络接口与无线网络名称
  let ssid = '';
  let lanIP = '';
  let lanIPv6 = '';
  let primaryInterface = '';
  let radio = '';

  if (typeof $network !== 'undefined' && $network) {
    if ($network.wifi && $network.wifi.ssid) {
      ssid = $network.wifi.ssid;
    }
    if ($network.v4 && $network.v4.primaryAddress) {
      lanIP = $network.v4.primaryAddress;
      primaryInterface = $network.v4.primaryInterface || '';
    }
    if ($network.v6 && $network.v6.primaryAddress) {
      lanIPv6 = $network.v6.primaryAddress;
    }
    const cellular = $network['cellular-data'] || {};
    radio = cellular.radio || '';
  }

  // 离线 / 飞行模式即时检测
  const isOffline = !lanIP && !lanIPv6 && !ssid;
  if (isOffline) {
    if (isEvent) {
      $done();
      return;
    }
    $done({
      title: '✈️ 飞行模式 / 暂无网络连接',
      content: '设备未接入任何网络\n请检查无线网络或蜂窝移动数据设置',
      icon: 'airplane',
      'icon-color': '#FF9500'
    });
    return;
  }

  // 通知关闭时，网络变化事件无需访问外部接口，避免后台产生额外流量。
  if (isEvent && arg.NOTIFY !== '1') {
    $done();
    return;
  }

  // 2. 并发拉取出口信息与双通道延迟测速
  const probeToken = 'network-info-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  const tasks = [
    getDomesticInfo(),
    getProxyInfo(probeToken, proxyPolicy),
    showRTT ? getDomesticRTT() : Promise.resolve(null),
    showRTT ? getNodeRTT(proxyPolicy) : Promise.resolve(null)
  ];

  const [direct, proxyExit, baiduRTT, nodeRTT] = await Promise.all(tasks);
  const { policy, relay, decisionPath } = await getRecentPolicy(probeToken);
  const { aiDivergeBadge } = await getPolicyTopology(decisionPath);

  // 3. 判定直连、原生链式或中转+WireGuard落地模式并组装文本
  const sameExit = Boolean(proxyExit && direct && proxyExit.ip === direct.ip);
  const isDirectMode = policy === 'DIRECT' || sameExit;
  const activeRelay = !isDirectMode ? relay : '';
  const topology = !isDirectMode ? parseNodeTopology(policy) : { isLanding: false, relaySummary: '' };
  const flag = isDirectMode ? '🔀' : (proxyExit ? getFlag(proxyExit.countryCode) : '🌐');

  const directLoc = direct ? formatLoc(direct.province, direct.city) : '';
  const directSummary = direct
    ? `${directLoc || '中国大陆'}${direct.isp ? ' · ' + direct.isp : ''}`
    : '信息获取失败';

  let proxySummary = '信息获取失败';
  let proxyASN = '';
  if (isDirectMode) {
    proxySummary = '未启用代理';
  } else if (proxyExit) {
    const locText = formatDetailedLoc(proxyExit.country, proxyExit.region, proxyExit.city) || '境外出口';
    const ispText = showISP ? cleanProxyISP(proxyExit.org, proxyExit.isp, proxyExit.asn) : '';
    proxyASN = proxyExit.asn ? String(proxyExit.asn) : '';
    proxySummary = ispText ? `${locText} · ${ispText}` : locText;
  }

  // 实际节点行合并链式/中转与落地信息，不显示协议名称，避免冗余
  const policyStr = policy === 'DIRECT'
    ? '直连'
    : (policy || (sameExit ? '直连' : '未识别'));
  let nodeDisplay = policyStr;
  if (!isDirectMode && policy) {
    if (activeRelay) {
      nodeDisplay = `${activeRelay} ➔ ${policyStr}`;
    } else if (topology.isLanding) {
      nodeDisplay = topology.relaySummary;
    }
  }

  // 4. 紧凑无重复排版：标题固定为 🌐 网络信息，正文只保留 直连 / 落地(或代理) / 节点
  const exitLabel = topology.isLanding ? '落地' : '代理';
  const accessType = formatAccessType(ssid, radio, primaryInterface);
  const lines = [
    `🇨🇳 直连：${directSummary}`,
    `${flag} ${exitLabel}：${proxySummary}`,
    `🚀 节点：${nodeDisplay}`
  ];

  if (aiDivergeBadge) {
    lines.push(`🤖 分流：${aiDivergeBadge}`);
  }

  if (showRTT) {
    const baiduStr = baiduRTT !== null ? `${baiduRTT}ms ${getHealthDot(baiduRTT)}` : '超时 ❌';
    const nodeStr = nodeRTT !== null ? `${nodeRTT}ms ${getHealthDot(nodeRTT)}` : '超时 ❌';
    lines.push(`⏱️ 延迟：国内 ${baiduStr} · 代理 ${nodeStr}`);
  }

  const panelContent = lines.join('\n');
  const panelTitle = '🌐 网络信息';

  const effectiveRelayKey = activeRelay || topology.relaySummary || '';

  // 5. 网络变动事件处理 (Event: network-changed)
  if (isEvent) {
    let lastState = null;
    try {
      const saved = $persistentStore.read('network_info_last_state');
      if (saved) lastState = JSON.parse(saved);
    } catch (e) {}

    const prevProxyIP = lastState ? (lastState.proxyIP !== undefined ? lastState.proxyIP : (lastState.landingIP || '')) : '';
    const prevRelay = lastState ? (lastState.relay || '') : '';
    const prevASN = lastState ? (lastState.proxyASN || '') : '';
    const currentState = {
      ssid: ssid,
      interface: primaryInterface,
      directIP: direct ? direct.ip : (lastState ? lastState.directIP : ''),
      proxyIP: proxyExit ? proxyExit.ip : prevProxyIP,
      proxyASN: proxyASN || prevASN,
      relay: effectiveRelayKey,
      policy: policyStr
    };

    const isChanged = Boolean(lastState) && (
      lastState.ssid !== currentState.ssid ||
      lastState.interface !== currentState.interface ||
      lastState.directIP !== currentState.directIP ||
      prevProxyIP !== currentState.proxyIP ||
      prevASN !== currentState.proxyASN ||
      prevRelay !== currentState.relay ||
      lastState.policy !== currentState.policy
    );

    $persistentStore.write(JSON.stringify(currentState), 'network_info_last_state');
    if (isChanged && arg.NOTIFY === '1') {
      const subTitle = `${accessType} ｜ ${nodeDisplay}`;
      const notifyLines = [
        `直连：${directSummary}`,
        `${exitLabel}：${proxySummary}`
      ];
      if (aiDivergeBadge) notifyLines.push(`分流：${aiDivergeBadge}`);
      if (showRTT) {
        notifyLines.push(`延迟：国内 ${baiduRTT !== null ? `${baiduRTT}ms` : '超时'} · 代理 ${nodeRTT !== null ? `${nodeRTT}ms` : '超时'}`);
      }
      $notification.post('网络环境已变动', subTitle, notifyLines.join('\n'));
    }
    $done();
    return;
  }

  // 面板刷新时同步当前基线，后续网络切换只通知真实变化。
  try {
    $persistentStore.write(JSON.stringify({
      ssid,
      interface: primaryInterface,
      directIP: direct ? direct.ip : '',
      proxyIP: proxyExit ? proxyExit.ip : '',
      proxyASN,
      relay: effectiveRelayKey,
      policy: policyStr
    }), 'network_info_last_state');
  } catch (e) {}

  // 6. 面板正常展示
  $done({
    title: panelTitle,
    content: panelContent,
    icon: ssid ? 'wifi' : (arg.ICON || 'network'),
    'icon-color': arg['ICON-COLOR'] || '#007AFF'
  });
})().catch((e) => {
  $done({
    title: '网络信息面板',
    content: `查询出错: ${e.message || e}`,
    icon: 'exclamationmark.triangle',
    'icon-color': '#FF3B30'
  });
});
