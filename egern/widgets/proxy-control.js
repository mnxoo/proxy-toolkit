/**
 * Egern Proxy Control & Network Status Widget
 * ------------------------------------------------------------
 * - "Muse Soft" look: warm cream + blush (light), deep plum (dark),
 *   hot-pink accent; status colors stay honest (green running,
 *   amber stopped, rose offline)
 * - Full compatibility across all 7 iOS widget families:
 *   systemSmall, systemMedium, systemLarge, systemExtraLarge,
 *   accessoryRectangular, accessoryCircular, accessoryInline
 * - One-tap proxy start/stop via official Egern URL Schemes
 *   (egern:/start & egern:/stop) with smart state detection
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
    btnStartBg: pick('#FF2E63', '#F2386E'),
    btnStopBg: pick('#E5484D', '#E5484D'),
    btnNeutralBg: pick('#F3E2E8', '#2C2433'),
    btnOnAccent: '#FFFFFF',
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
// than the node latencies Egern shows, so HTTP comes first here. Two
// attempts per URL, best result wins — the same "best of two" rule Egern
// uses for its own via-proxy ping. The geo-IP lookup time is never used
// as latency: a full HTTPS request (DNS + TCP + TLS + JSON) through a
// proxy routinely takes 1000+ ms from China.
const LATENCY_URLS = [
  'http://www.gstatic.com/generate_204',
  'http://1.1.1.1/generate_204',
  'https://www.google.com/generate_204',
  'https://connectivitycheck.gstatic.com/generate_204',
];

async function fetchLatencyMs(ctx, { policy, timeoutMs }) {
  if (!ctx || !ctx.http || typeof ctx.http.get !== 'function') {
    return null;
  }
  const probeTimeout = Math.min(timeoutMs, 2000);
  for (const url of LATENCY_URLS) {
    let best = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      const started = Date.now();
      try {
        const options = {
          timeout: probeTimeout,
          headers: { 'User-Agent': 'Egern-Widget/1.0' },
        };
        if (policy) {
          options.policy = policy;
        }
        const resp = await ctx.http.get(url, options);
        if (resp && resp.status >= 200 && resp.status < 400) {
          const ms = Math.max(1, Date.now() - started);
          best = best === null ? ms : Math.min(best, ms);
        }
      } catch (_) {
        // Try again / next endpoint
      }
    }
    if (best !== null) return best;
  }
  return null;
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
  // Prefer the lightweight 204 probe; fall back to the geo lookup time so
  // the display never gets worse than before if the 204 endpoints fail.
  const geoLatency =
    (proxyProbe && proxyProbe.latencyMs) || (directProbe && directProbe.latencyMs) || null;
  const latencyMs = lightProxy || lightDirect || geoLatency;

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
      label: state.isCached ? '离线 · 缓存' : '网络离线',
      shortLabel: '离线',
      icon: 'wifi.exclamationmark',
      color: palette.red,
      bg: palette.redBg,
      border: palette.redBorder,
    };
  }
  if (state.isProxyActive) {
    return {
      label: '代理运行中',
      shortLabel: '运行中',
      icon: 'checkmark.shield.fill',
      color: palette.green,
      bg: palette.greenBg,
      border: palette.greenBorder,
    };
  }
  return {
    label: '直连 / 已停止',
    shortLabel: '已停止',
    icon: 'shield.slash.fill',
    color: palette.amber,
    bg: palette.amberBg,
    border: palette.amberBorder,
  };
}

function toggleMeta(state, palette) {
  if (state.isProxyActive) {
    return {
      url: 'egern:/stop',
      label: '停止代理',
      shortLabel: '停止',
      icon: 'stop.circle.fill',
      bg: palette.btnStopBg,
    };
  }
  return {
    url: 'egern:/start',
    label: '启动代理',
    shortLabel: '启动',
    icon: 'play.circle.fill',
    bg: palette.btnStartBg,
  };
}

function formatLocation(geo) {
  if (!geo) return '暂无数据';
  const flag = countryCodeToFlag(geo.countryCode);
  const place = geo.city || geo.country || geo.countryCode || '未知地区';
  return `${flag} ${place}`;
}

function buildStatusBadge(meta) {
  return {
    type: 'stack',
    direction: 'row',
    alignItems: 'center',
    gap: 4,
    padding: [3, 8],
    backgroundColor: meta.bg,
    borderRadius: 99,
    borderWidth: 1,
    borderColor: meta.border,
    children: [
      {
        type: 'image',
        src: `sf-symbol:${meta.icon}`,
        width: 11,
        height: 11,
        color: meta.color,
      },
      {
        type: 'text',
        text: meta.shortLabel,
        font: { size: 11, weight: 'semibold' },
        textColor: meta.color,
        maxLines: 1,
      },
    ],
  };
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

function buildActionButton({ url, icon, label, bg, fg, borderColor, flex }) {
  return {
    type: 'stack',
    direction: 'row',
    alignItems: 'center',
    gap: 5,
    padding: [7, 10],
    backgroundColor: bg,
    borderRadius: 10,
    ...(borderColor ? { borderWidth: 1, borderColor } : {}),
    ...(flex ? { flex } : {}),
    url,
    children: [
      { type: 'spacer' },
      {
        type: 'image',
        src: `sf-symbol:${icon}`,
        width: 13,
        height: 13,
        color: fg,
      },
      {
        type: 'text',
        text: label,
        font: { size: 12, weight: 'semibold' },
        textColor: fg,
        maxLines: 1,
        minScale: 0.85,
      },
      { type: 'spacer' },
    ],
  };
}

// ---------- Family-Specific Layouts ----------

function renderSmall(state, config, palette, refreshAfter) {
  const sMeta = statusMeta(state, palette);
  const tMeta = toggleMeta(state, palette);
  const egressIp = maskIp(state.egress && state.egress.ip, config.hideIp);
  const locText = formatLocation(state.egress);

  // iOS systemSmall only supports one tap URL (the root widget url)
  return {
    type: 'widget',
    url: tMeta.url,
    refreshAfter,
    padding: 13,
    gap: 6,
    backgroundGradient: {
      type: 'linear',
      colors: palette.bgGradient,
      startPoint: { x: 0, y: 0 },
      endPoint: { x: 1, y: 1 },
    },
    children: [
      {
        type: 'stack',
        direction: 'row',
        alignItems: 'center',
        gap: 6,
        children: [
          {
            type: 'image',
            src: `sf-symbol:${sMeta.icon}`,
            width: 16,
            height: 16,
            color: sMeta.color,
          },
          {
            type: 'text',
            text: truncate(config.title, 10),
            font: { size: 14, weight: 'bold' },
            textColor: palette.textPrimary,
            maxLines: 1,
            minScale: 0.8,
          },
          { type: 'spacer' },
          state.latencyMs
            ? {
                type: 'text',
                text: `${state.latencyMs}ms`,
                font: { size: 10, weight: 'medium', family: 'Menlo' },
                textColor: palette.textSecondary,
                maxLines: 1,
              }
            : { type: 'spacer', length: 0 },
        ],
      },
      {
        type: 'text',
        text: sMeta.label,
        font: { size: 12, weight: 'semibold' },
        textColor: sMeta.color,
        maxLines: 1,
      },
      { type: 'spacer' },
      {
        type: 'stack',
        direction: 'column',
        alignItems: 'start',
        gap: 2,
        children: [
          {
            type: 'text',
            text: locText,
            font: { size: 12, weight: 'medium' },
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
      },
      {
        type: 'stack',
        direction: 'row',
        alignItems: 'center',
        gap: 4,
        padding: [7, 10],
        backgroundColor: tMeta.bg,
        borderRadius: 12,
        children: [
          { type: 'spacer' },
          {
            type: 'image',
            src: `sf-symbol:${tMeta.icon}`,
            width: 12,
            height: 12,
            color: palette.btnOnAccent,
          },
          {
            type: 'text',
            text: `点击${tMeta.label}`,
            font: { size: 11, weight: 'semibold' },
            textColor: palette.btnOnAccent,
            maxLines: 1,
          },
          { type: 'spacer' },
        ],
      },
    ],
  };
}

function renderMedium(state, config, palette, refreshAfter) {
  const sMeta = statusMeta(state, palette);
  const tMeta = toggleMeta(state, palette);
  const egressIp = maskIp(state.egress && state.egress.ip, config.hideIp);
  const egressSub = state.egress
    ? `${formatLocation(state.egress)}${state.egress.asn ? ` · ${state.egress.asn}` : ''}`
    : '等待检测';
  const localPrimary = state.device.localIpv4 || (state.direct && maskIp(state.direct.ip, config.hideIp)) || '--';
  const localSub = truncate(state.device.netLabel, 18);

  return {
    type: 'widget',
    url: tMeta.url,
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
      // Header row
      {
        type: 'stack',
        direction: 'row',
        alignItems: 'center',
        gap: 6,
        children: [
          {
            type: 'image',
            src: 'sf-symbol:globe.asia.australia.fill',
            width: 16,
            height: 16,
            color: palette.accent,
          },
          {
            type: 'text',
            text: truncate(config.title, 14),
            font: { size: 15, weight: 'bold' },
            textColor: palette.textPrimary,
            maxLines: 1,
          },
          buildStatusBadge(sMeta),
          { type: 'spacer' },
          state.latencyMs
            ? {
                type: 'text',
                text: `${state.latencyMs}ms`,
                font: { size: 11, weight: 'medium', family: 'Menlo' },
                textColor: palette.textSecondary,
                maxLines: 1,
              }
            : {
                type: 'date',
                date: state.updatedAt,
                format: 'relative',
                font: { size: 10, weight: 'regular' },
                textColor: palette.textMuted,
                maxLines: 1,
              },
        ],
      },
      // Two-column info cards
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
            icon: 'network',
            iconColor: sMeta.color,
            title: state.isProxyActive ? '代理出口' : '当前出口',
            primary: egressIp,
            secondary: truncate(egressSub, 22),
            palette,
            flex: 1,
          }),
        ],
      },
      // Action bar: smart toggle + explicit Start/Stop fallback buttons
      {
        type: 'stack',
        direction: 'row',
        alignItems: 'center',
        gap: 8,
        children: [
          buildActionButton({
            url: tMeta.url,
            icon: tMeta.icon,
            label: `一键${tMeta.label}`,
            bg: tMeta.bg,
            fg: palette.btnOnAccent,
            flex: 2,
          }),
          buildActionButton({
            url: 'egern:/start',
            icon: 'play.fill',
            label: 'Start',
            bg: palette.cardBg,
            fg: palette.green,
            borderColor: palette.cardBorder,
            flex: 1,
          }),
          buildActionButton({
            url: 'egern:/stop',
            icon: 'stop.fill',
            label: 'Stop',
            bg: palette.cardBg,
            fg: palette.red,
            borderColor: palette.cardBorder,
            flex: 1,
          }),
        ],
      },
    ],
  };
}

function renderLarge(state, config, palette, refreshAfter) {
  const sMeta = statusMeta(state, palette);
  const tMeta = toggleMeta(state, palette);
  const egressIp = maskIp(state.egress && state.egress.ip, config.hideIp);
  const directIp = maskIp(state.direct && state.direct.ip, config.hideIp);
  const dnsText =
    state.device.dnsServers.length > 0
      ? state.device.dnsServers.slice(0, 2).join(', ')
      : '系统默认';
  const orgText = (state.egress && (state.egress.org || state.egress.asn)) || '未知运营商';

  return {
    type: 'widget',
    url: tMeta.url,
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
            type: 'image',
            src: 'sf-symbol:globe.asia.australia.fill',
            width: 20,
            height: 20,
            color: palette.accent,
          },
          {
            type: 'text',
            text: truncate(config.title, 18),
            font: { size: 17, weight: 'bold' },
            textColor: palette.textPrimary,
            maxLines: 1,
          },
          buildStatusBadge(sMeta),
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
            title: 'DNS / 延迟',
            primary: state.latencyMs ? `${state.latencyMs} ms` : '--',
            secondary: truncate(dnsText, 24),
            palette,
            flex: 1,
          }),
        ],
      },
      // Org / ASN detail strip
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
      { type: 'spacer' },
      // Controls
      {
        type: 'stack',
        direction: 'row',
        alignItems: 'center',
        gap: 8,
        children: [
          buildActionButton({
            url: tMeta.url,
            icon: tMeta.icon,
            label: `一键${tMeta.label}`,
            bg: tMeta.bg,
            fg: palette.btnOnAccent,
            flex: 2,
          }),
          buildActionButton({
            url: 'egern:/start',
            icon: 'play.fill',
            label: '启动',
            bg: palette.cardBg,
            fg: palette.green,
            borderColor: palette.cardBorder,
            flex: 1,
          }),
          buildActionButton({
            url: 'egern:/stop',
            icon: 'stop.fill',
            label: '停止',
            bg: palette.cardBg,
            fg: palette.red,
            borderColor: palette.cardBorder,
            flex: 1,
          }),
        ],
      },
    ],
  };
}

function renderAccessoryRectangular(state, config, palette, refreshAfter) {
  const sMeta = statusMeta(state, palette);
  const tMeta = toggleMeta(state, palette);
  const ip = maskIp(state.egress && state.egress.ip, config.hideIp);

  return {
    type: 'widget',
    url: tMeta.url,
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
            type: 'image',
            src: `sf-symbol:${sMeta.icon}`,
            width: 12,
            height: 12,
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
        text: `点按${tMeta.label}`,
        font: { size: 'caption2', weight: 'medium' },
        opacity: 0.8,
        maxLines: 1,
      },
    ],
  };
}

function renderAccessoryCircular(state, palette, refreshAfter) {
  const sMeta = statusMeta(state, palette);
  const tMeta = toggleMeta(state, palette);

  return {
    type: 'widget',
    url: tMeta.url,
    refreshAfter,
    children: [
      {
        type: 'stack',
        direction: 'column',
        alignItems: 'center',
        gap: 2,
        children: [
          {
            type: 'image',
            src: `sf-symbol:${sMeta.icon}`,
            width: 18,
            height: 18,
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
  const tMeta = toggleMeta(state, palette);
  const flag = state.egress ? countryCodeToFlag(state.egress.countryCode) : '🌐';

  return {
    type: 'widget',
    url: tMeta.url,
    refreshAfter,
    children: [
      {
        type: 'text',
        text: `${truncate(config.title, 8)} ${sMeta.shortLabel} ${flag}`,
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
      url: 'egern:/start',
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
          text: truncate((err && err.message) || '点击启动代理并重试', 60),
          font: { size: 'caption1' },
          textColor: palette.textSecondary,
          maxLines: 2,
        },
      ],
    };
  }
}
