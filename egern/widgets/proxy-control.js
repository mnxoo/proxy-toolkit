/**
 * Egern Proxy Control & Network Status Widget
 * ------------------------------------------------------------
 * - "Muse Soft" look: warm cream + blush (light), pure black (dark),
 *   hot-pink accent; status colors stay honest (green running,
 *   amber stopped, rose offline)
 * - Full compatibility across all 7 iOS widget families:
 *   systemSmall, systemMedium, systemLarge, systemExtraLarge,
 *   accessoryRectangular, accessoryCircular, accessoryInline
 * - Tap opens Egern (no toggle — the widget is a status display;
 *   start/stop happens inside the app)
 * - The egress city is the hero; latency is a big number right under
 *   the title, above the city — the first thing the eye lands on
 * - Resilient multi-endpoint IP/Geo failover, offline cache,
 *   built-in ctx.lookupIP enrichment, and defensive ctx guards
 *
 * Optional Environment Variables (ctx.env):
 *   TITLE            Widget header title (default: "Egern")
 *   PROXY_POLICY     Policy name for proxy probe (default: DefaultProxy)
 *   NODE_TAGS        Map egress ASN/org to a 3-letter node tag shown next
 *                    to the city, e.g. "AS25820:JMS,IT7:JMS,AS24940:HZN,
 *                    Hetzner:HZN,AS174:LSR,Cogent:LSR" (default). A match
 *                    is an ASN number (with or without the AS prefix) or
 *                    an org substring.
 *                    Egern exposes no node-name API, so the tag is
 *                    derived from the egress IP's ASN/organization;
 *                    add your own pairs (e.g. "AS12345:LSR") for nodes
 *                    the defaults don't cover.
 *   REFRESH_MINUTES  Auto-refresh interval in minutes (default: 15, min: 5)
 *                    NOTE: iOS gives each widget a limited daily refresh
 *                    budget. 5 min sounds fresher but burns the budget and
 *                    the system then throttles refreshes for hours, leaving
 *                    the widget stale. 15 min is the sustainable default.
 *   TIMEOUT_MS       Per-request HTTP timeout in ms (default: 3500)
 *   HIDE_IP          "true" to mask middle octets of IP addresses (default: "false")
 *   THEME            "auto" | "dark" | "light" (default: "auto")
 */

const CACHE_KEY = 'egern_proxy_widget_cache_v1';

const IP_ENDPOINTS = [
  {
    name: 'ip.sb',
    url: 'https://api.ip.sb/geoip',
    parse: (d) => ({
      ip: d.ip || '',
      countryCode: d.country_code || '',
      country: d.country || '',
      city: d.city || '',
      org: d.organization || d.isp || '',
      asn: d.asn ? `AS${d.asn}` : '',
    }),
  },
  {
    name: 'ipwho.is',
    url: 'https://ipwho.is/',
    parse: (d) => {
      if (d && d.success === false) return null;
      return {
        ip: d.ip || '',
        countryCode: d.country_code || '',
        country: d.country || '',
        city: d.city || '',
        org: (d.connection && (d.connection.org || d.connection.isp)) || '',
        asn: d.connection && d.connection.asn ? `AS${d.connection.asn}` : '',
      };
    },
  },
  {
    name: 'ifconfig.co',
    url: 'https://ifconfig.co/json',
    parse: (d) => ({
      ip: d.ip || '',
      countryCode: d.country_iso || '',
      country: d.country || '',
      city: d.city || '',
      org: d.asn_org || '',
      asn: d.asn || '',
    }),
  },
];

// ---------- Theme & Color Helpers ----------
// "Muse Soft" look: warm cream + blush in light mode, hot-pink accent.
// Dark mode follows the iPhone standard instead: a pure-black background
// (#000000) with neutral dark-gray cards, so the widget sits naturally
// next to the system's own widgets. Status colors stay honest: green
// still means running, amber stopped, rose offline.
function makePalette(themeMode) {
  const pick = (light, dark) => {
    if (themeMode === 'light') return light;
    if (themeMode === 'dark') return dark;
    return { light, dark };
  };

  return {
    bgGradient: [
      pick('#FFF9F3', '#000000'),
      pick('#FDEEF3', '#000000'),
    ],
    cardBg: pick('#FFFFFFCC', '#1C1C1ECC'),
    cardBorder: pick('#F2D7E0', '#38383ACC'),
    pillBg: pick('#FBEFF4', '#342839'),
    textPrimary: pick('#2E2230', '#FFF7F9'),
    textSecondary: pick('#7A6A73', '#C4B3C0'),
    textMuted: pick('#9A8A93', '#8A7A86'),
    accent: pick('#FF2E63', '#FF6B9D'),
    green: pick('#149A6B', '#2FD39A'),
    greenBg: pick('#DDF5E9', '#0F3D2C88'),
    greenBorder: pick('#8FDDBF', '#2FD39A55'),
    amber: pick('#C77414', '#F5A623'),
    amberBg: pick('#FDF0D3', '#4A2F0888'),
    amberBorder: pick('#F3CE73', '#F5A62355'),
    red: pick('#DF3E4D', '#F26D6D'),
    redBg: pick('#FDE3E6', '#571B2288'),
    redBorder: pick('#F6A8B0', '#F26D6D55'),
  };
}

// ---------- Utility Helpers ----------

function safeEnv(ctx, key, fallback) {
  try {
    const val = ctx && ctx.env ? ctx.env[key] : undefined;
    if (val === undefined || val === null || String(val).trim() === '') {
      return fallback;
    }
    return String(val).trim();
  } catch (_) {
    return fallback;
  }
}

function clampInt(raw, fallback, min, max) {
  const n = parseInt(raw, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function maskIp(ip, shouldHide) {
  if (!ip) return '--';
  if (!shouldHide) return ip;
  if (ip.includes('.')) {
    const parts = ip.split('.');
    if (parts.length === 4) return `${parts[0]}.${parts[1]}.*.*`;
  }
  if (ip.includes(':')) {
    const parts = ip.split(':');
    return `${parts.slice(0, 2).join(':')}::*`;
  }
  return ip;
}

function truncate(str, maxLen) {
  if (!str) return '';
  const s = String(str).trim();
  return s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s;
}

// ---------- Node Tag ----------
// Egern's scripting API exposes no node name — the widget cannot ask
// which proxy node is active. What it can see is the egress IP's ASN
// and organization from the geo lookup, so the node tag is derived
// from those: NODE_TAGS is a comma-separated list of `match:TAG`
// pairs; a match is an ASN number (with or without the "AS" prefix)
// or a case-insensitive organization substring. First match wins.
// Defaults: IT7 Networks (AS25820, the network Just My Socks runs on)
// maps to JMS, Hetzner (AS24940) maps to HZN, Cogent (AS174) maps to LSR.
const DEFAULT_NODE_TAGS = 'AS25820:JMS,IT7:JMS,AS24940:HZN,Hetzner:HZN,AS174:LSR,Cogent:LSR';

function parseNodeTags(raw) {
  const out = [];
  for (const part of String(raw || '').split(',')) {
    const idx = part.indexOf(':');
    if (idx <= 0) continue;
    const match = part.slice(0, idx).trim();
    const tag = part.slice(idx + 1).trim();
    if (match && tag) out.push({ match, tag });
  }
  return out;
}

function nodeTagOf(geo, nodeTags) {
  if (!geo || !nodeTags || nodeTags.length === 0) return '';
  const asnNorm = String(geo.asn || '').replace(/^AS/i, '').toUpperCase();
  const orgLower = String(geo.org || '').toLowerCase();
  for (const { match, tag } of nodeTags) {
    const m = match.trim();
    if (!m) continue;
    // ASN form: digits, optionally "AS"-prefixed.
    if (/^AS?\d+$/i.test(m)) {
      if (asnNorm && asnNorm === m.replace(/^AS/i, '').toUpperCase()) return tag;
    } else if (orgLower && orgLower.includes(m.toLowerCase())) {
      return tag;
    }
  }
  return '';
}

function readCache(ctx) {
  try {
    if (ctx && ctx.storage && typeof ctx.storage.getJSON === 'function') {
      return ctx.storage.getJSON(CACHE_KEY);
    }
    if (ctx && ctx.storage && typeof ctx.storage.get === 'function') {
      const raw = ctx.storage.get(CACHE_KEY);
      return raw ? JSON.parse(raw) : null;
    }
  } catch (_) {}
  return null;
}

function writeCache(ctx, data) {
  try {
    if (ctx && ctx.storage && typeof ctx.storage.setJSON === 'function') {
      ctx.storage.setJSON(CACHE_KEY, data);
    } else if (ctx && ctx.storage && typeof ctx.storage.set === 'function') {
      ctx.storage.set(CACHE_KEY, JSON.stringify(data));
    }
  } catch (_) {}
}

function enrichWithLookupIP(ctx, info) {
  if (!info || !info.ip) return info;
  try {
    if (ctx && typeof ctx.lookupIP === 'function') {
      const local = ctx.lookupIP(info.ip);
      if (local) {
        return {
          ...info,
          countryCode: info.countryCode || local.country || '',
          org: info.org || local.organization || '',
          asn: info.asn || (local.asn ? `AS${local.asn}` : ''),
        };
      }
    }
  } catch (_) {}
  return info;
}

// ---------- Network Probing & State Detection ----------

function readDeviceInfo(ctx) {
  const dev = (ctx && ctx.device) || {};
  const wifi = dev.wifi || {};
  const cellular = dev.cellular || {};
  const ipv4 = dev.ipv4 || {};
  const ipv6 = dev.ipv6 || {};
  const dnsServers = Array.isArray(dev.dnsServers) ? dev.dnsServers.filter(Boolean) : [];

  const isWifi = Boolean(wifi.ssid);
  const netType = isWifi
    ? 'Wi-Fi'
    : cellular.carrier || cellular.radio
      ? '蜂窝网络'
      : '网络';
  const netLabel = isWifi
    ? wifi.ssid
    : [cellular.carrier, cellular.radio].filter(Boolean).join(' ') || '未连接';
  const netIcon = isWifi
    ? 'wifi'
    : cellular.carrier || cellular.radio
      ? 'antenna.radiowaves.left.and.right'
      : 'network.slash';

  // Local signal: Egern TUN / Fake-IP DNS (198.18.x.x / 127.0.0.1 / utun)
  const hasFakeIpDns = dnsServers.some(
    (d) => /^198\.18\./.test(d) || /^198\.19\./.test(d) || d === '127.0.0.1' || d === '::1'
  );
  const hasUtun =
    (typeof ipv4.interface === 'string' && ipv4.interface.startsWith('utun')) ||
    (typeof ipv6.interface === 'string' && ipv6.interface.startsWith('utun'));

  return {
    isWifi,
    netType,
    netLabel,
    netIcon,
    localIpv4: ipv4.address || '',
    localIpv6: ipv6.address || '',
    iface: ipv4.interface || ipv6.interface || '',
    dnsServers,
    hasLocalProxySignal: hasFakeIpDns || hasUtun,
  };
}

async function fetchGeoWithFailover(ctx, { policy, timeoutMs }) {
  if (!ctx || !ctx.http || typeof ctx.http.get !== 'function') {
    return null;
  }

  for (const ep of IP_ENDPOINTS) {
    try {
      const options = {
        timeout: timeoutMs,
        headers: {
          'User-Agent': 'Egern-Widget/1.0',
          Accept: 'application/json',
        },
      };
      if (policy) {
        options.policy = policy;
      }
      const resp = await ctx.http.get(ep.url, options);
      if (!resp || resp.status < 200 || resp.status >= 300) continue;
      const json = await resp.json();
      const parsed = ep.parse(json);
      if (parsed && parsed.ip) {
        return {
          ...enrichWithLookupIP(ctx, parsed),
          source: ep.name,
        };
      }
    } catch (_) {
      // Try next failover endpoint
    }
  }
  return null;
}

// Latency probe: Egern measures node latency with a plain-HTTP 204
// request — no TLS handshake (its URL Test Settings default to
// https://www.gstatic.com/generate_204, and the common
// proxy_latency_test_url is http://1.1.1.1/generate_204). Both HTTP
// endpoints are probed concurrently and the best wins, so one slow
// endpoint cannot dominate; HTTPS is only a fallback when both HTTP
// endpoints fail. Each endpoint is warmed up first: a fresh request
// from the scripting sandbox pays the full connection setup, which is
// why the first measurement once read ~700 ms while Egern's own test
// shows ~100 ms — the timed request right after reuses the warm
// connection when the HTTP client pools keep-alive connections.
async function fetchLatencyMs(ctx, { policy, timeoutMs }) {
  if (!ctx || !ctx.http || typeof ctx.http.get !== 'function') {
    return null;
  }
  const probeTimeout = Math.min(timeoutMs, 2000);
  const optionsFor = () => {
    const options = {
      timeout: probeTimeout,
      headers: { 'User-Agent': 'Egern-Widget/1.0' },
    };
    if (policy) {
      options.policy = policy;
    }
    return options;
  };
  // Un-timed warm-up request: opens (and, when the client pools
  // keep-alive connections, keeps) the connection so the timed request
  // right after it measures the steady-state latency, not the setup cost.
  const warm = async (url) => {
    try {
      await ctx.http.get(url, optionsFor());
    } catch (_) {
      // The timed attempt below fails the same way; move on.
    }
  };
  const probe = async (url) => {
    await warm(url);
    const started = Date.now();
    try {
      const resp = await ctx.http.get(url, optionsFor());
      if (resp && resp.status >= 200 && resp.status < 400) {
        return Math.max(1, Date.now() - started);
      }
    } catch (_) {
      // Try the next endpoint / phase
    }
    return null;
  };
  const bestOf = (results) => {
    const ok = results.filter((v) => v !== null);
    return ok.length ? Math.min(...ok) : null;
  };
  // HTTP first: no TLS handshake, matches Egern's own node test.
  const httpBest = bestOf(
    await Promise.all([
      probe('http://www.gstatic.com/generate_204'),
      probe('http://1.1.1.1/generate_204'),
    ]),
  );
  if (httpBest !== null) return httpBest;
  // HTTPS only when both HTTP endpoints fail.
  return bestOf(
    await Promise.all([
      probe('https://www.google.com/generate_204'),
      probe('https://connectivitycheck.gstatic.com/generate_204'),
    ]),
  );
}

async function collectState(ctx, config) {
  const device = readDeviceInfo(ctx);
  const cached = readCache(ctx);

  const [proxyProbe, directProbe, lightProxy, lightDirect] = await Promise.all([
    fetchGeoWithFailover(ctx, {
      policy: config.proxyPolicy || undefined,
      timeoutMs: config.timeoutMs,
    }),
    fetchGeoWithFailover(ctx, {
      policy: 'DIRECT',
      timeoutMs: config.timeoutMs,
    }),
    fetchLatencyMs(ctx, {
      policy: config.proxyPolicy || undefined,
      timeoutMs: config.timeoutMs,
    }),
    fetchLatencyMs(ctx, {
      policy: 'DIRECT',
      timeoutMs: config.timeoutMs,
    }),
  ]);

  const online = Boolean(proxyProbe || directProbe);
  const egress = proxyProbe || directProbe || (cached && cached.egress) || null;
  const direct = directProbe || (cached && cached.direct) || null;
  const latencyMs = lightProxy || lightDirect || null;
  // Determine proxy active state using multi-signal consensus.
  // IP evidence wins: when both probes return an egress IP, equal IPs
  // prove the traffic is NOT going through the proxy, no matter what the
  // local signals say. (iOS can keep the Fake-IP DNS 198.18.x.x in
  // dnsServers for a while after the tunnel drops; letting that stale
  // signal override the IP evidence left the widget stuck on "running"
  // long after the proxy was stopped.) The local TUN / Fake-IP DNS
  // signal only decides when IP evidence is missing (a probe failed).
  let isProxyActive = false;
  if (online) {
    if (proxyProbe && directProbe && proxyProbe.ip && directProbe.ip) {
      isProxyActive = proxyProbe.ip !== directProbe.ip;
    } else if (device.hasLocalProxySignal) {
      isProxyActive = true;
    } else if (proxyProbe && !directProbe) {
      isProxyActive = true;
    }
  } else {
    // Offline: never trust the cached on/off state. The cache can still say
    // "running" after the proxy was stopped, which would leave the toggle
    // button stuck on "stop". Only the live TUN / Fake-IP DNS signal counts
    // when the probes cannot run. (The cache still supplies IP/location
    // text above; it just no longer decides the toggle state.)
    isProxyActive = device.hasLocalProxySignal;
  }

  // Node tag: only when the egress is a proxy exit (running), or when
  // offline and the egress comes from cache. When stopped, the egress
  // is the direct connection, so no tag applies.
  const nodeTag = (isProxyActive || !online)
    ? nodeTagOf(egress, config.nodeTags)
    : '';

  const nowIso = new Date().toISOString();
  const state = {
    online,
    isCached: !online && Boolean(cached),
    isProxyActive,
    device,
    egress,
    direct,
    latencyMs,
    nodeTag,
    updatedAt: online ? nowIso : (cached && cached.updatedAt) || nowIso,
  };

  if (online) {
    writeCache(ctx, {
      isProxyActive,
      egress,
      direct,
      updatedAt: nowIso,
    });
  }

  return state;
}

// ---------- Reusable DSL Building Blocks ----------

function statusMeta(state, palette) {
  if (!state.online) {
    return {
      shortLabel: '离线',
      dot: '🔴',
      color: palette.red,
      bg: palette.redBg,
      border: palette.redBorder,
    };
  }
  if (state.isProxyActive) {
    return {
      shortLabel: '运行中',
      dot: '🟢',
      color: palette.green,
      bg: palette.greenBg,
      border: palette.greenBorder,
    };
  }
  return {
    shortLabel: '已停止',
    dot: '🔴',
    color: palette.amber,
    bg: palette.amberBg,
    border: palette.amberBorder,
  };
}

// No country flag by design: the city name alone is calmer.
function formatLocation(geo) {
  if (!geo) return '暂无数据';
  return geo.city || geo.country || geo.countryCode || '未知地区';
}

// Hero: egress city with the node tag (JMS/HZN/LSR) when known —
// a small accent tag on the city's baseline, like the "ms" unit.
function heroCity(state, palette, size) {
  const city = {
    type: 'text',
    text: formatLocation(state.egress),
    font: { size, weight: 'semibold' },
    textColor: palette.textPrimary,
    maxLines: 1,
    minScale: 0.7,
  };
  if (!state.nodeTag) return city;
  return {
    type: 'stack',
    direction: 'row',
    alignItems: 'end',
    gap: 6,
    children: [
      {
        type: 'text',
        text: state.nodeTag,
        font: { size: Math.max(12, Math.round(size / 2)), weight: 'semibold' },
        textColor: palette.accent,
        maxLines: 1,
      },
      city,
    ],
  };
}

// ---------- Family-Specific Layouts ----------

// Latency line shared by small/medium/large: one big left-aligned
// number in the status color, placed between the title and the city —
// the first thing the eye lands on after the header. The unit is half
// the number's size and sits on its baseline, so "184 ms" reads as a
// big number with a quiet unit. Offline: a single muted note instead.
function latencyLine(state, palette, size) {
  const sMeta = statusMeta(state, palette);
  if (!state.online) {
    return {
      type: 'text',
      text: '离线 · 缓存数据',
      font: { size: 11, weight: 'regular' },
      textColor: palette.textMuted,
      maxLines: 1,
    };
  }
  if (!state.latencyMs) {
    return {
      type: 'text',
      text: '--',
      font: { size, weight: 'semibold' },
      textColor: palette.textMuted,
      maxLines: 1,
    };
  }
  return {
    type: 'stack',
    direction: 'row',
    alignItems: 'end',
    gap: 3,
    children: [
      {
        type: 'text',
        text: `${state.latencyMs}`,
        font: { size, weight: 'semibold' },
        textColor: sMeta.color,
        maxLines: 1,
        minScale: 0.8,
      },
      {
        type: 'text',
        text: 'ms',
        font: { size: Math.round(size / 2), weight: 'semibold' },
        textColor: sMeta.color,
        maxLines: 1,
      },
    ],
  };
}

function renderSmall(state, config, palette, refreshAfter) {
  const sMeta = statusMeta(state, palette);
  const egressIp = maskIp(state.egress && state.egress.ip, config.hideIp);

  // Tap opens Egern; the widget itself never starts/stops the proxy.
  // Premium minimal layout: header at the top, a big latency number
  // under it, then the egress city and IP anchored at the bottom.
  return {
    type: 'widget',
    url: 'egern:/',
    refreshAfter,
    padding: 15,
    gap: 5,
    backgroundGradient: {
      type: 'linear',
      colors: palette.bgGradient,
      startPoint: { x: 0, y: 0 },
      endPoint: { x: 1, y: 1 },
    },
    children: [
      // Header: status dot + title
      {
        type: 'stack',
        direction: 'row',
        alignItems: 'center',
        gap: 6,
        children: [
          {
            type: 'text',
            text: sMeta.dot,
            font: { size: 16 },
            maxLines: 1,
          },
          {
            type: 'text',
            text: truncate(config.title, 10),
            font: { size: 16, weight: 'semibold' },
            textColor: palette.textPrimary,
            maxLines: 1,
            minScale: 0.8,
          },
        ],
      },
      { type: 'spacer' },
      // Latency hero: big number between the title and the city
      latencyLine(state, palette, 28),
      // Hero: the egress city, large and calm, with the node tag
      heroCity(state, palette, 24),
      {
        type: 'text',
        text: egressIp,
        font: { size: 12, weight: 'regular', family: 'Menlo' },
        textColor: palette.textSecondary,
        maxLines: 1,
        minScale: 0.72,
      },
    ],
  };
}

function renderMedium(state, config, palette, refreshAfter) {
  const sMeta = statusMeta(state, palette);
  const egressIp = maskIp(state.egress && state.egress.ip, config.hideIp);
  const directIp = maskIp(state.direct && state.direct.ip, config.hideIp);
  // Right column: the direct exit while the proxy runs (the comparison
  // that matters); the local network once stopped, so the two columns
  // never duplicate each other.
  const rightLabel = state.isProxyActive ? '直连出口' : '本地网络';
  const rightPrimary = state.isProxyActive
    ? truncate(formatLocation(state.direct), 18)
    : truncate(state.device.netLabel, 12);
  const rightSub = state.isProxyActive
    ? directIp
    : (state.device.localIpv4 || '--');

  return {
    type: 'widget',
    url: 'egern:/',
    refreshAfter,
    padding: [14, 16],
    gap: 8,
    backgroundGradient: {
      type: 'linear',
      colors: palette.bgGradient,
      startPoint: { x: 0, y: 0 },
      endPoint: { x: 1, y: 1 },
    },
    children: [
      // Header: status dot + title
      {
        type: 'stack',
        direction: 'row',
        alignItems: 'center',
        gap: 6,
        children: [
          {
            type: 'text',
            text: sMeta.dot,
            font: { size: 16 },
            maxLines: 1,
          },
          {
            type: 'text',
            text: truncate(config.title, 14),
            font: { size: 16, weight: 'semibold' },
            textColor: palette.textPrimary,
            maxLines: 1,
          },
        ],
      },
      { type: 'spacer' },
      // Latency hero: big number between the title and the city
      latencyLine(state, palette, 28),
      // Main row: egress hero on the left, direct/local on the right
      {
        type: 'stack',
        direction: 'row',
        alignItems: 'end',
        gap: 10,
        children: [
          {
            type: 'stack',
            direction: 'column',
            alignItems: 'start',
            gap: 3,
            flex: 1,
            children: [
              heroCity(state, palette, 28),
              {
                type: 'text',
                text: egressIp,
                font: { size: 12, weight: 'regular', family: 'Menlo' },
                textColor: palette.textSecondary,
                maxLines: 1,
                minScale: 0.72,
              },
            ],
          },
          {
            type: 'stack',
            direction: 'column',
            alignItems: 'end',
            gap: 3,
            children: [
              {
                type: 'text',
                text: rightLabel,
                font: { size: 10, weight: 'medium' },
                textColor: palette.textMuted,
                maxLines: 1,
              },
              {
                type: 'text',
                text: rightPrimary,
                font: { size: 15, weight: 'semibold' },
                textColor: palette.textPrimary,
                maxLines: 1,
              },
              {
                type: 'text',
                text: rightSub,
                font: { size: 12, weight: 'regular', family: 'Menlo' },
                textColor: palette.textSecondary,
                maxLines: 1,
              },
            ],
          },
        ],
      },
    ],
  };
}

function renderLarge(state, config, palette, refreshAfter) {
  const sMeta = statusMeta(state, palette);
  const egressIp = maskIp(state.egress && state.egress.ip, config.hideIp);
  const directIp = maskIp(state.direct && state.direct.ip, config.hideIp);
  const dnsText =
    state.device.dnsServers.length > 0
      ? state.device.dnsServers.slice(0, 2).join(', ')
      : '系统默认';
  const orgText = (state.egress && (state.egress.org || state.egress.asn)) || '未知运营商';

  return {
    type: 'widget',
    url: 'egern:/',
    refreshAfter,
    padding: 18,
    gap: 12,
    backgroundGradient: {
      type: 'linear',
      colors: palette.bgGradient,
      startPoint: { x: 0, y: 0 },
      endPoint: { x: 1, y: 1 },
    },
    children: [
      // Header
      {
        type: 'stack',
        direction: 'row',
        alignItems: 'center',
        gap: 8,
        children: [
          {
            type: 'text',
            text: sMeta.dot,
            font: { size: 18 },
            maxLines: 1,
          },
          {
            type: 'text',
            text: truncate(config.title, 18),
            font: { size: 18, weight: 'semibold' },
            textColor: palette.textPrimary,
            maxLines: 1,
          },
        ],
      },
      // Latency hero: big number between the title and the city
      latencyLine(state, palette, 28),
      // Hero row: egress city (left, large) + direct exit (right)
      {
        type: 'stack',
        direction: 'row',
        alignItems: 'end',
        gap: 12,
        children: [
          {
            type: 'stack',
            direction: 'column',
            alignItems: 'start',
            gap: 4,
            flex: 1,
            children: [
              heroCity(state, palette, 36),
              {
                type: 'text',
                text: egressIp,
                font: { size: 13, weight: 'regular', family: 'Menlo' },
                textColor: palette.textSecondary,
                maxLines: 1,
                minScale: 0.72,
              },
            ],
          },
          {
            type: 'stack',
            direction: 'column',
            alignItems: 'end',
            gap: 4,
            children: [
              {
                type: 'text',
                text: '直连出口',
                font: { size: 11, weight: 'medium' },
                textColor: palette.textMuted,
                maxLines: 1,
              },
              {
                type: 'text',
                text: truncate(formatLocation(state.direct), 18),
                font: { size: 16, weight: 'semibold' },
                textColor: palette.textPrimary,
                maxLines: 1,
              },
              {
                type: 'text',
                text: directIp,
                font: { size: 13, weight: 'regular', family: 'Menlo' },
                textColor: palette.textSecondary,
                maxLines: 1,
              },
            ],
          },
        ],
      },
      // Row: local network + DNS — flat label/value rows, no boxes
      {
        type: 'stack',
        direction: 'row',
        alignItems: 'start',
        gap: 12,
        children: [
          {
            type: 'stack',
            direction: 'column',
            alignItems: 'start',
            gap: 3,
            flex: 1,
            children: [
              {
                type: 'text',
                text: '本地网络',
                font: { size: 11, weight: 'medium' },
                textColor: palette.textMuted,
                maxLines: 1,
              },
              {
                type: 'text',
                text: truncate(state.device.netLabel, 18),
                font: { size: 15, weight: 'semibold' },
                textColor: palette.textPrimary,
                maxLines: 1,
              },
              {
                type: 'text',
                text: state.device.localIpv4 || '--',
                font: { size: 12, weight: 'regular', family: 'Menlo' },
                textColor: palette.textSecondary,
                maxLines: 1,
              },
            ],
          },
          {
            type: 'stack',
            direction: 'column',
            alignItems: 'start',
            gap: 3,
            flex: 1,
            children: [
              {
                type: 'text',
                text: 'DNS 服务器',
                font: { size: 11, weight: 'medium' },
                textColor: palette.textMuted,
                maxLines: 1,
              },
              {
                type: 'text',
                text: truncate(dnsText, 18),
                font: { size: 15, weight: 'semibold' },
                textColor: palette.textPrimary,
                maxLines: 1,
                minScale: 0.8,
              },
              {
                type: 'text',
                text: state.device.isWifi ? 'Wi-Fi' : state.device.netType,
                font: { size: 12, weight: 'regular' },
                textColor: palette.textSecondary,
                maxLines: 1,
              },
            ],
          },
        ],
      },
      { type: 'spacer' },
      // Org / ASN detail strip (tap opens Egern connections) — flat row
      {
        type: 'stack',
        direction: 'row',
        alignItems: 'center',
        gap: 8,
        url: 'egern:/connections',
        children: [
          {
            type: 'image',
            src: 'sf-symbol:building.2.fill',
            width: 13,
            height: 13,
            color: palette.textSecondary,
          },
          {
            type: 'text',
            text: truncate(orgText, 32),
            font: { size: 12, weight: 'medium' },
            textColor: palette.textPrimary,
            maxLines: 1,
            flex: 1,
          },
          {
            type: 'text',
            text: '查看连接 ›',
            font: { size: 11, weight: 'semibold' },
            textColor: palette.accent,
            maxLines: 1,
          },
        ],
      },
    ],
  };
}

function renderAccessoryRectangular(state, config, palette, refreshAfter) {
  const sMeta = statusMeta(state, palette);
  const ip = maskIp(state.egress && state.egress.ip, config.hideIp);

  return {
    type: 'widget',
    url: 'egern:/',
    refreshAfter,
    gap: 2,
    children: [
      {
        type: 'stack',
        direction: 'row',
        alignItems: 'center',
        gap: 4,
        children: [
          {
            type: 'text',
            text: sMeta.dot,
            font: { size: 12 },
            maxLines: 1,
          },
          {
            type: 'text',
            text: `${truncate(config.title, 8)} · ${sMeta.shortLabel}`,
            font: { size: 'headline', weight: 'semibold' },
            maxLines: 1,
            minScale: 0.8,
          },
        ],
      },
      {
        type: 'text',
        text: state.nodeTag
          ? `${state.nodeTag} · ${formatLocation(state.egress)} · ${ip}`
          : `${formatLocation(state.egress)} · ${ip}`,
        font: { size: 'caption1', weight: 'regular' },
        maxLines: 1,
        minScale: 0.75,
      },
      {
        type: 'text',
        text: state.latencyMs ? `延迟 ${state.latencyMs} ms` : '延迟 --',
        font: { size: 'caption1', weight: 'medium' },
        opacity: 0.8,
        maxLines: 1,
      },
    ],
  };
}

function renderAccessoryCircular(state, palette, refreshAfter) {
  const sMeta = statusMeta(state, palette);

  return {
    type: 'widget',
    url: 'egern:/',
    refreshAfter,
    children: [
      {
        type: 'stack',
        direction: 'column',
        alignItems: 'center',
        gap: 2,
        children: [
          {
            type: 'text',
            text: sMeta.dot,
            font: { size: 20 },
            maxLines: 1,
          },
          {
            type: 'text',
            text: state.isProxyActive ? 'ON' : 'OFF',
            font: { size: 11, weight: 'bold' },
            maxLines: 1,
          },
        ],
      },
    ],
  };
}

function renderAccessoryInline(state, config, palette, refreshAfter) {
  const sMeta = statusMeta(state, palette);
  return {
    type: 'widget',
    url: 'egern:/',
    refreshAfter,
    children: [
      {
        type: 'text',
        text: `${sMeta.dot} ${truncate(config.title, 8)} ${sMeta.shortLabel}`,
        font: { size: 'body', weight: 'medium' },
        maxLines: 1,
      },
    ],
  };
}

// ---------- Entry Point ----------

export default async function (ctx) {
  const config = {
    title: safeEnv(ctx, 'TITLE', 'Egern'),
    proxyPolicy: safeEnv(ctx, 'PROXY_POLICY', 'DefaultProxy'),
    nodeTags: parseNodeTags(safeEnv(ctx, 'NODE_TAGS', DEFAULT_NODE_TAGS)),
    refreshMinutes: clampInt(safeEnv(ctx, 'REFRESH_MINUTES', '15'), 5, 5, 180),
    timeoutMs: clampInt(safeEnv(ctx, 'TIMEOUT_MS', '3500'), 3500, 1500, 10000),
    hideIp: safeEnv(ctx, 'HIDE_IP', 'false').toLowerCase() === 'true',
    theme: safeEnv(ctx, 'THEME', 'auto').toLowerCase(),
  };

  const palette = makePalette(config.theme);
  const refreshAfter = new Date(Date.now() + config.refreshMinutes * 60 * 1000).toISOString();
  const family = (ctx && ctx.widgetFamily) || 'systemMedium';

  try {
    const state = await collectState(ctx, config);

    switch (family) {
      case 'systemSmall':
        return renderSmall(state, config, palette, refreshAfter);
      case 'systemLarge':
      case 'systemExtraLarge':
        return renderLarge(state, config, palette, refreshAfter);
      case 'accessoryRectangular':
        return renderAccessoryRectangular(state, config, palette, refreshAfter);
      case 'accessoryCircular':
        return renderAccessoryCircular(state, palette, refreshAfter);
      case 'accessoryInline':
        return renderAccessoryInline(state, config, palette, refreshAfter);
      case 'systemMedium':
      default:
        return renderMedium(state, config, palette, refreshAfter);
    }
  } catch (err) {
    // Hard fallback: never return an invalid DSL even on unexpected runtime errors
    return {
      type: 'widget',
      url: 'egern:/',
      refreshAfter,
      padding: 14,
      gap: 6,
      backgroundColor: palette.cardBg,
      children: [
        {
          type: 'text',
          text: `${config.title} 状态异常`,
          font: { size: 'headline', weight: 'bold' },
          textColor: palette.red,
          maxLines: 1,
        },
        {
          type: 'text',
          text: truncate((err && err.message) || '打开 Egern 查看详情', 60),
          font: { size: 'caption1' },
          textColor: palette.textSecondary,
          maxLines: 2,
        },
      ],
    };
  }
}
