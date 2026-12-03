/**
 * Egern Proxy Control & Network Status Widget
 * ------------------------------------------------------------
 * - "Muse Soft" look: warm cream + blush (light), deep plum (dark),
 *   hot-pink accent; status colors stay honest (green running,
 *   amber stopped, rose offline)
 * - Full compatibility across all 7 iOS widget families:
 *   systemSmall, systemMedium, systemLarge, systemExtraLarge,
 *   accessoryRectangular, accessoryCircular, accessoryInline
 * - Tap opens Egern (no toggle — the widget is a status display;
 *   start/stop happens inside the app)
 * - Resilient multi-endpoint IP/Geo failover, offline cache,
 *   built-in ctx.lookupIP enrichment, and defensive ctx guards
 *
 * Optional Environment Variables (ctx.env):
 *   TITLE            Widget header title (default: "Egern")
 *   PROXY_POLICY     Policy name for proxy probe (default: DefaultProxy)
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
// "Muse Soft" look: warm cream + blush in light mode, deep plum in dark
// mode, hot-pink accent. Soft and fluffy, but status colors stay honest:
// green still means running, amber stopped, rose offline.
function makePalette(themeMode) {
  const pick = (light, dark) => {
    if (themeMode === 'light') return light;
    if (themeMode === 'dark') return dark;
    return { light, dark };
  };

  return {
    bgGradient: [
      pick('#FFF9F3', '#1D1420'),
      pick('#FDEEF3', '#261A29'),
    ],
    cardBg: pick('#FFFFFFCC', '#2C2233CC'),
    cardBorder: pick('#F2D7E0', '#40334A'),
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

function countryCodeToFlag(code) {
  if (!code || typeof code !== 'string' || code.length !== 2) return '🌐';
  const upper = code.toUpperCase();
  const c1 = upper.charCodeAt(0);
  const c2 = upper.charCodeAt(1);
  if (c1 < 65 || c1 > 90 || c2 < 65 || c2 > 90) return '🌐';
  return String.fromCodePoint(0x1f1e6 + (c1 - 65), 0x1f1e6 + (c2 - 65));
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
    const started = Date.now();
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
          latencyMs: Math.max(1, Date.now() - started),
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
// proxy_latency_test_url is http://1.1.1.1/generate_204). An HTTPS probe
// adds a full TLS handshake on top and reads several hundred ms higher
// than the node latencies Egern shows, so HTTP comes first here.
// Both HTTP endpoints are probed concurrently and the best wins, so one
// slow endpoint cannot dominate the number; HTTPS is only a fallback
// when both HTTP endpoints fail. Each endpoint is also warmed up first:
// a fresh request from the scripting sandbox pays the full connection
// setup (DNS + connect to the node + proxy handshake, plus TLS for
// HTTPS), which is why the first measurement read ~700 ms while Egern's
// own test shows ~100 ms — Egern's native test reuses warm connections.
// The timed request right after reuses the warm connection when the
// HTTP client pools keep-alive connections. If it does not pool, the
// warm-up is just one extra request and the number is no worse than
// before. The geo-IP lookup time is NEVER used as latency: a full HTTPS
// request (DNS + TCP + TLS + JSON) through a proxy routinely takes
// 1000+ ms from China, and falling back to it is how the widget once
// showed ~1300 ms against a real ~200 ms.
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
  // NOTE: the geo-IP lookup time is deliberately NOT a latency fallback.
  // A full HTTPS lookup (DNS + TCP + TLS + JSON) through a proxy
  // routinely takes 1000+ ms from China; showing it as "latency" is how
  // the widget once displayed ~1300 ms against a real ~200 ms. When the
  // 204 probes fail, latency stays unknown ("--") instead of a fake number.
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

  const nowIso = new Date().toISOString();
  const state = {
    online,
    isCached: !online && Boolean(cached),
    isProxyActive,
    device,
    egress,
    direct,
    latencyMs,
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

function formatLocation(geo) {
  if (!geo) return '暂无数据';
  const flag = countryCodeToFlag(geo.countryCode);
  const place = geo.city || geo.country || geo.countryCode || '未知地区';
  return `${flag} ${place}`;
}

function buildInfoCard({ icon, iconColor, title, primary, secondary, palette, flex }) {
  return {
    type: 'stack',
    direction: 'column',
    alignItems: 'start',
    gap: 3,
    padding: [8, 10],
    backgroundColor: palette.cardBg,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: palette.cardBorder,
    ...(flex ? { flex } : {}),
    children: [
      {
        type: 'stack',
        direction: 'row',
        alignItems: 'center',
        gap: 4,
        children: [
          {
            type: 'image',
            src: `sf-symbol:${icon}`,
            width: 12,
            height: 12,
            color: iconColor,
          },
          {
            type: 'text',
            text: title,
            font: { size: 11, weight: 'medium' },
            textColor: palette.textSecondary,
            maxLines: 1,
          },
        ],
      },
      {
        type: 'text',
        text: primary,
        font: { size: 13, weight: 'semibold', family: 'Menlo' },
        textColor: palette.textPrimary,
        maxLines: 1,
        minScale: 0.72,
      },
      {
        type: 'text',
        text: secondary,
        font: { size: 11, weight: 'regular' },
        textColor: palette.textSecondary,
        maxLines: 1,
        minScale: 0.8,
      },
    ],
  };
}

// ---------- Family-Specific Layouts ----------

function renderSmall(state, config, palette, refreshAfter) {
  const sMeta = statusMeta(state, palette);
  const egressIp = maskIp(state.egress && state.egress.ip, config.hideIp);
  const locText = formatLocation(state.egress);

  // Tap opens Egern; the widget itself never starts/stops the proxy.
  return {
    type: 'widget',
    url: 'egern:/',
    refreshAfter,
    padding: 13,
    gap: 5,
    backgroundGradient: {
      type: 'linear',
      colors: palette.bgGradient,
      startPoint: { x: 0, y: 0 },
      endPoint: { x: 1, y: 1 },
    },
    children: [
      // Header: status dot + title + freshness (the dot says it all,
      // so there is no separate "running" label anymore)
      {
        type: 'stack',
        direction: 'row',
        alignItems: 'center',
        gap: 6,
        children: [
          {
            type: 'text',
            text: sMeta.dot,
            font: { size: 15 },
            maxLines: 1,
          },
          {
            type: 'text',
            text: truncate(config.title, 10),
            font: { size: 15, weight: 'bold' },
            textColor: palette.textPrimary,
            maxLines: 1,
            minScale: 0.8,
          },
          { type: 'spacer' },
          {
            type: 'date',
            date: state.updatedAt,
            format: 'relative',
            font: { size: 10, weight: 'regular' },
            textColor: palette.textMuted,
            maxLines: 1,
          },
        ],
      },
      // Hero: big latency number in the status color
      state.latencyMs
        ? {
            type: 'stack',
            direction: 'row',
            alignItems: 'end',
            gap: 4,
            children: [
              {
                type: 'text',
                text: `${state.latencyMs}`,
                font: { size: 36, weight: 'bold', family: 'Menlo' },
                textColor: sMeta.color,
                maxLines: 1,
                minScale: 0.7,
              },
              {
                type: 'text',
                text: 'ms',
                font: { size: 15, weight: 'semibold' },
                textColor: sMeta.color,
                maxLines: 1,
              },
            ],
          }
        : {
            type: 'text',
            text: state.online ? '--' : sMeta.shortLabel,
            font: { size: 30, weight: 'bold' },
            textColor: sMeta.color,
            maxLines: 1,
          },
      {
        type: 'text',
        text: state.online ? `延迟 · ${config.proxyPolicy}` : '离线 · 显示缓存数据',
        font: { size: 11, weight: 'medium' },
        textColor: palette.textSecondary,
        maxLines: 1,
      },
      { type: 'spacer' },
      {
        type: 'text',
        text: locText,
        font: { size: 13, weight: 'medium' },
        textColor: palette.textPrimary,
        maxLines: 1,
        minScale: 0.8,
      },
      {
        type: 'text',
        text: egressIp,
        font: { size: 11, weight: 'regular', family: 'Menlo' },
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
  const egressSub = state.egress
    ? `${formatLocation(state.egress)}${state.egress.asn ? ` · ${state.egress.asn}` : ''}`
    : '等待检测';
  const directIp = maskIp(state.direct && state.direct.ip, config.hideIp);
  const directSub = state.direct ? truncate(formatLocation(state.direct), 22) : '等待检测';
  const localPrimary = state.device.localIpv4 || (state.direct && maskIp(state.direct.ip, config.hideIp)) || '--';
  const localSub = truncate(state.device.netLabel, 18);

  return {
    type: 'widget',
    url: 'egern:/',
    refreshAfter,
    padding: [12, 14],
    gap: 8,
    backgroundGradient: {
      type: 'linear',
      colors: palette.bgGradient,
      startPoint: { x: 0, y: 0 },
      endPoint: { x: 1, y: 1 },
    },
    children: [
      // Header: status dot + title + freshness
      {
        type: 'stack',
        direction: 'row',
        alignItems: 'center',
        gap: 6,
        children: [
          {
            type: 'text',
            text: sMeta.dot,
            font: { size: 15 },
            maxLines: 1,
          },
          {
            type: 'text',
            text: truncate(config.title, 14),
            font: { size: 15, weight: 'bold' },
            textColor: palette.textPrimary,
            maxLines: 1,
          },
          { type: 'spacer' },
          {
            type: 'date',
            date: state.updatedAt,
            format: 'relative',
            font: { size: 11, weight: 'regular' },
            textColor: palette.textMuted,
            maxLines: 1,
          },
        ],
      },
      // Hero: big latency on the left, egress on the right
      {
        type: 'stack',
        direction: 'row',
        alignItems: 'end',
        gap: 10,
        children: [
          state.latencyMs
            ? {
                type: 'stack',
                direction: 'row',
                alignItems: 'end',
                gap: 4,
                children: [
                  {
                    type: 'text',
                    text: `${state.latencyMs}`,
                    font: { size: 36, weight: 'bold', family: 'Menlo' },
                    textColor: sMeta.color,
                    maxLines: 1,
                    minScale: 0.7,
                  },
                  {
                    type: 'text',
                    text: 'ms',
                    font: { size: 14, weight: 'semibold' },
                    textColor: sMeta.color,
                    maxLines: 1,
                  },
                ],
              }
            : {
                type: 'text',
                text: state.online ? '--' : sMeta.shortLabel,
                font: { size: 26, weight: 'bold' },
                textColor: sMeta.color,
                maxLines: 1,
              },
          { type: 'spacer' },
          {
            type: 'stack',
            direction: 'column',
            alignItems: 'end',
            gap: 2,
            children: [
              {
                type: 'text',
                text: `${state.isProxyActive ? '代理出口' : '当前出口'} · ${config.proxyPolicy}`,
                font: { size: 11, weight: 'medium' },
                textColor: palette.textSecondary,
                maxLines: 1,
              },
              {
                type: 'text',
                text: truncate(egressSub, 22),
                font: { size: 13, weight: 'semibold' },
                textColor: palette.textPrimary,
                maxLines: 1,
              },
              {
                type: 'text',
                text: egressIp,
                font: { size: 11, weight: 'regular', family: 'Menlo' },
                textColor: palette.textSecondary,
                maxLines: 1,
              },
            ],
          },
        ],
      },
      // Bottom: local network + direct egress
      {
        type: 'stack',
        direction: 'row',
        alignItems: 'center',
        gap: 8,
        children: [
          buildInfoCard({
            icon: state.device.netIcon,
            iconColor: palette.accent,
            title: state.device.netType,
            primary: localPrimary,
            secondary: localSub,
            palette,
            flex: 1,
          }),
          buildInfoCard({
            icon: 'arrow.triangle.branch',
            iconColor: palette.accent,
            title: '直连出口',
            primary: directIp,
            secondary: directSub,
            palette,
            flex: 1,
          }),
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
    padding: 16,
    gap: 10,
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
            font: { size: 17 },
            maxLines: 1,
          },
          {
            type: 'text',
            text: truncate(config.title, 18),
            font: { size: 17, weight: 'bold' },
            textColor: palette.textPrimary,
            maxLines: 1,
          },
          { type: 'spacer' },
          {
            type: 'date',
            date: state.updatedAt,
            format: 'relative',
            font: { size: 11, weight: 'regular' },
            textColor: palette.textMuted,
            maxLines: 1,
          },
        ],
      },
      // Hero: big latency + policy caption
      {
        type: 'stack',
        direction: 'row',
        alignItems: 'end',
        gap: 10,
        children: [
          state.latencyMs
            ? {
                type: 'stack',
                direction: 'row',
                alignItems: 'end',
                gap: 5,
                children: [
                  {
                    type: 'text',
                    text: `${state.latencyMs}`,
                    font: { size: 44, weight: 'bold', family: 'Menlo' },
                    textColor: sMeta.color,
                    maxLines: 1,
                    minScale: 0.7,
                  },
                  {
                    type: 'text',
                    text: 'ms',
                    font: { size: 16, weight: 'semibold' },
                    textColor: sMeta.color,
                    maxLines: 1,
                  },
                ],
              }
            : {
                type: 'text',
                text: state.online ? '--' : sMeta.shortLabel,
                font: { size: 32, weight: 'bold' },
                textColor: sMeta.color,
                maxLines: 1,
              },
          { type: 'spacer' },
          {
            type: 'stack',
            direction: 'column',
            alignItems: 'end',
            gap: 2,
            children: [
              {
                type: 'text',
                text: state.online ? `延迟 · ${config.proxyPolicy}` : '离线 · 显示缓存数据',
                font: { size: 12, weight: 'medium' },
                textColor: palette.textSecondary,
                maxLines: 1,
              },
              {
                type: 'text',
                text: truncate(formatLocation(state.egress), 20),
                font: { size: 13, weight: 'semibold' },
                textColor: palette.textPrimary,
                maxLines: 1,
              },
            ],
          },
        ],
      },
      // Row 1: Egress & Direct
      {
        type: 'stack',
        direction: 'row',
        alignItems: 'center',
        gap: 10,
        children: [
          buildInfoCard({
            icon: 'network',
            iconColor: sMeta.color,
            title: state.isProxyActive ? '代理出口' : '当前出口',
            primary: egressIp,
            secondary: truncate(formatLocation(state.egress), 20),
            palette,
            flex: 1,
          }),
          buildInfoCard({
            icon: 'arrow.triangle.branch',
            iconColor: palette.accent,
            title: '直连出口',
            primary: directIp,
            secondary: truncate(formatLocation(state.direct), 20),
            palette,
            flex: 1,
          }),
        ],
      },
      // Row 2: Local Network & DNS
      {
        type: 'stack',
        direction: 'row',
        alignItems: 'center',
        gap: 10,
        children: [
          buildInfoCard({
            icon: state.device.netIcon,
            iconColor: palette.accent,
            title: `${state.device.netType}${state.device.iface ? ` (${state.device.iface})` : ''}`,
            primary: state.device.localIpv4 || '--',
            secondary: truncate(state.device.netLabel, 20),
            palette,
            flex: 1,
          }),
          buildInfoCard({
            icon: 'server.rack',
            iconColor: palette.amber,
            title: 'DNS 服务器',
            primary: truncate(dnsText, 18),
            secondary: state.device.isWifi ? 'Wi-Fi' : state.device.netType,
            palette,
            flex: 1,
          }),
        ],
      },
      { type: 'spacer' },
      // Org / ASN detail strip (tap opens Egern connections)
      {
        type: 'stack',
        direction: 'row',
        alignItems: 'center',
        gap: 8,
        padding: [8, 12],
        backgroundColor: palette.cardBg,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: palette.cardBorder,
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
        text: `${formatLocation(state.egress)} · ${ip}`,
        font: { size: 'caption1', weight: 'regular' },
        maxLines: 1,
        minScale: 0.75,
      },
      {
        type: 'text',
        text: state.latencyMs ? `延迟 ${state.latencyMs} ms` : '延迟 --',
        font: { size: 'caption2', weight: 'medium' },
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
  const flag = state.egress ? countryCodeToFlag(state.egress.countryCode) : '🌐';

  return {
    type: 'widget',
    url: 'egern:/',
    refreshAfter,
    children: [
      {
        type: 'text',
        text: `${sMeta.dot} ${truncate(config.title, 8)} ${sMeta.shortLabel} ${flag}`,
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
