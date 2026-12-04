function nodeBootstrapDefaults(value, directOnly = false) {
  // Unscoped upstream defaults can describe a local application listener or ordinary
  // public bootstrap DNS. Neither is a private node resolver to carry to another device.
  const publicHosts = new Set(['dns.alidns.com', 'doh.pub', 'dns.google', 'cloudflare-dns.com',
    '1.1.1.1', '1.0.0.1', '8.8.8.8', '8.8.4.4', '223.5.5.5', '223.6.6.6', '119.29.29.29', '9.9.9.9']);
  const resolvers = (Array.isArray(value) ? value : [value]).filter(s => {
    if (typeof s !== 'string' || !s || s.length > 2048 || /[\s\\]/.test(s)) return false;
    // A raw profile may name an outbound group that a regional override replaces.
    // A resolver for the nodes themselves must be reachable before any such group works.
    if (directOnly && (!/^(?:https|tls|quic|udp|tcp):\/\//i.test(s) ||
        (s.includes('#') && !/^DIRECT(?:&|$)/.test(s.slice(s.indexOf('#') + 1))))) return false;
    let u;
    if (typeof URL === 'function') {
      try { u = new URL(s); } catch { return false; }
    } else {
      // Embedded JS engines may only implement ECMAScript. Accept canonical DNS URLs here.
      const parts = /^(https:|tls:|quic:|udp:|tcp:)\/\/(\[[0-9a-f:]+\]|[a-z0-9.-]+)(?::(\d{1,5}))?(\/[^?#]*)?(\?[^#]*)?(?:#.*)?$/i.exec(s);
      if (!parts || Number(parts[3]) > 65535) return false;
      u = { protocol: parts[1].toLowerCase(), hostname: parts[2], port: parts[3],
        pathname: parts[4] || '', search: parts[5] };
    }
    const host = u.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
    const ipv4 = /^\d+\.\d+\.\d+\.\d+$/.test(host);
    if (directOnly && ((!host.includes('.') && !host.includes(':')) || /^(?:[0-9.]+|0x[0-9a-f.]+)$/.test(host) &&
        (!ipv4 || host.split('.').some(part => String(Number(part)) !== part || Number(part) > 255)))) return false;
    if (host === 'localhost' || host.endsWith('.localhost') || (ipv4 && (/^(?:0\.|127\.|10\.|192\.168\.|169\.254\.)/.test(host) ||
        /^172\.(?:1[6-9]|2\d|3[01])\./.test(host) || /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host))) ||
        host === '::' || host === '::1' || (host.includes(':') && (/^(?:f[cd]|fe[89ab][0-9a-f]:|::ffff:)/.test(host) || /^[0:]+(?:0|1)$/.test(host)))) return false;
    const standardPort = !u.port || (u.protocol === 'https:' && u.port === '443') ||
      (['tls:', 'quic:'].includes(u.protocol) && u.port === '853') || (u.protocol === 'udp:' && u.port === '53');
    const ordinaryPublic = publicHosts.has(host) && standardPort && !u.search && !u.username && !u.password &&
      (u.pathname === '/dns-query' || u.pathname === '/' || u.pathname === '');
    return !ordinaryPublic;
  }).map(s => s.includes('#') ? s : s + '#DIRECT');
  return [...new Set(resolvers)];
}

module.exports = { nodeBootstrapDefaults };
