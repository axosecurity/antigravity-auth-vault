/**
 * Universal Antigravity Auth Vault
 * Real-Time AI Quota Monitoring, Token Refresh & Visual Dashboard
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const { CLIENT_ID, CLIENT_SECRET, TOKEN_URL, QUOTA_URL, USER_QUOTA_URL, CACHE_TTL_MS, GREEN, YELLOW, RED, CYAN, BOLD, DIM, NC } = require('./config');
const { keyringRead } = require('./keyring');

function postJson(url, data, headers = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const bodyStr = typeof data === 'string' ? data : JSON.stringify(data);
    const req = https.request(parsed, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(bodyStr),
        ...headers
      },
      timeout: 10000
    }, (res) => {
      let raw = '';
      res.on('data', chunk => raw += chunk);
      res.on('end', () => {
        if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
          try {
            resolve(JSON.parse(raw));
          } catch (_) {
            resolve(raw);
          }
        } else {
          reject(new Error(`HTTP ${res.statusCode}: ${raw}`));
        }
      });
    });

    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Request timed out'));
    });
    req.write(bodyStr);
    req.end();
  });
}

function parseTokenEmail(tokenData) {
  if (!tokenData) return '';
  try {
    const data = typeof tokenData === 'string' ? JSON.parse(tokenData) : tokenData;
    if (data.id_token_email) return data.id_token_email;
    const idToken = data.id_token || (data.token && data.token.id_token);
    if (!idToken) return '';
    const parts = idToken.split('.');
    if (parts.length < 2) return '';
    const payload = Buffer.from(parts[1], 'base64').toString('utf8');
    const claims = JSON.parse(payload);
    return claims.email || '';
  } catch (_) {
    return '';
  }
}

function parseTokenExpiry(tokenData) {
  if (!tokenData) return '';
  try {
    const data = typeof tokenData === 'string' ? JSON.parse(tokenData) : tokenData;
    const idToken = data.id_token || (data.token && data.token.id_token);
    if (idToken) {
      const parts = idToken.split('.');
      if (parts.length >= 2) {
        const payload = Buffer.from(parts[1], 'base64').toString('utf8');
        const claims = JSON.parse(payload);
        if (claims.exp) {
          const dt = new Date(claims.exp * 1000);
          return dt.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
        }
      }
    }
    const expStr = (data.token && data.token.expiry) || data.expiry;
    if (expStr) {
      const dt = new Date(expStr);
      if (!isNaN(dt.getTime())) {
        return dt.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
      }
    }
    return '';
  } catch (_) {
    return '';
  }
}

function getTokenEmail(tokenFile) {
  if (tokenFile && tokenFile !== 'keychain' && fs.existsSync(tokenFile)) {
    try {
      const content = fs.readFileSync(tokenFile, 'utf8');
      return parseTokenEmail(content);
    } catch (_) {}
  }
  const kr = keyringRead();
  return parseTokenEmail(kr);
}

function getTokenExpiry(tokenFile) {
  if (tokenFile && tokenFile !== 'keychain' && fs.existsSync(tokenFile)) {
    try {
      const content = fs.readFileSync(tokenFile, 'utf8');
      return parseTokenExpiry(content);
    } catch (_) {}
  }
  const kr = keyringRead();
  return parseTokenExpiry(kr);
}

async function refreshAccessToken(refreshToken) {
  const body = {
    client_id: CLIENT_ID,
    client_secret: CLIENT_SECRET,
    refresh_token: refreshToken,
    grant_type: 'refresh_token'
  };
  const res = await postJson(TOKEN_URL, body);
  return res || {};
}

function formatResetCountdown(targetDateStr) {
  if (!targetDateStr) return '';
  try {
    const target = new Date(targetDateStr).getTime();
    const diffSec = Math.floor((target - Date.now()) / 1000);
    if (diffSec <= 0) return 'resets soon';
    const days = Math.floor(diffSec / 86400);
    const hours = Math.floor((diffSec % 86400) / 3600);
    const mins = Math.floor((diffSec % 3600) / 60);

    if (days > 0) return `${days}d ${hours}h`;
    if (hours > 0) return `${hours}h ${mins}m`;
    return `${mins}m`;
  } catch (_) {
    return '';
  }
}

async function getProfileQuota(profileDir, force = false) {
  const tokenFile = path.join(profileDir, 'antigravity-oauth-token');
  const cacheFile = path.join(profileDir, 'quota_cache.json');

  if (!fs.existsSync(tokenFile)) return null;

  let tokenData;
  try {
    tokenData = JSON.parse(fs.readFileSync(tokenFile, 'utf8'));
  } catch (_) {
    return null;
  }

  const tokObj = tokenData.token || tokenData;
  let accessToken = tokObj.access_token || tokenData.access_token;
  const refreshToken = tokObj.refresh_token || tokenData.refresh_token;

  const CLOUDCODE_HOSTS = [
    'https://daily-cloudcode-pa.googleapis.com',
    'https://cloudcode-pa.googleapis.com'
  ];
  const METADATA = {
    ideType: 'ANTIGRAVITY',
    platform: 'PLATFORM_UNSPECIFIED',
    pluginType: 'GEMINI'
  };

  let summary = null;
  let userQuota = null;
  let noLicense = false;
  let authFailed = false;

  function buildHeaders(token) {
    const osType = process.platform === 'win32' ? 'windows' : process.platform;
    return {
      'Authorization': `Bearer ${token}`,
      'User-Agent': `antigravity/hub/2.34.0 (aidev_client; os_type=${osType}; arch=${process.arch})`,
      'X-Goog-Api-Client': 'google-cloud-sdk vscode_cloudshelleditor/0.1',
      'Client-Metadata': JSON.stringify(METADATA)
    };
  }

  async function postWithFallback(endpointPath, body, headers) {
    for (const host of CLOUDCODE_HOSTS) {
      try {
        return await postJson(`${host}${endpointPath}`, body, headers);
      } catch (err) {
        const msg = err ? String(err.message) : '';
        if (msg.includes('HTTP 401')) {
          authFailed = true;
          throw err;
        }
        if (msg.includes('HTTP 403')) {
          noLicense = true;
        }
      }
    }
    return null;
  }

  async function resolveProjectId(headers) {
    const loadRes = await postWithFallback('/v1internal:loadCodeAssist', { metadata: METADATA }, headers);
    if (!loadRes) return null;
    if (loadRes.cloudaicompanionProject) return loadRes.cloudaicompanionProject;

    // Onboard user if cloudaicompanionProject is missing
    const allowed = Array.isArray(loadRes.allowedTiers) ? loadRes.allowedTiers : [];
    const defaultTier = allowed.find(t => t.isDefault) || allowed[0];
    const tierId = (defaultTier && defaultTier.id) ? defaultTier.id : 'free-tier';

    let onboardRes = await postWithFallback('/v1internal:onboardUser', { tierId, metadata: METADATA }, headers);
    let attempts = 0;
    while (onboardRes && !onboardRes.done && onboardRes.name && attempts < 5) {
      await new Promise(r => setTimeout(r, 1000));
      onboardRes = await postWithFallback(`/v1internal/${onboardRes.name}`, {}, headers);
      attempts++;
    }
    if (onboardRes && onboardRes.response && onboardRes.response.cloudaicompanionProject) {
      return onboardRes.response.cloudaicompanionProject.id || onboardRes.response.cloudaicompanionProject;
    }
    return null;
  }

  async function fetchQuotaEndpoints(token) {
    noLicense = false;
    authFailed = false;
    const headers = buildHeaders(token);
    const projectId = await resolveProjectId(headers);
    if (!projectId) {
      return { summary: null, userQuota: null };
    }
    const body = { project: projectId };
    const [sRes, uRes] = await Promise.all([
      postWithFallback('/v1internal:retrieveUserQuotaSummary', body, headers),
      postWithFallback('/v1internal:fetchAvailableModels', body, headers)
    ]);
    return { summary: sRes, userQuota: uRes };
  }

  if (accessToken) {
    try {
      const res = await fetchQuotaEndpoints(accessToken);
      summary = res.summary;
      userQuota = res.userQuota;
    } catch (_) {}
  }

  if (!summary && !userQuota && (!noLicense || authFailed) && refreshToken) {
    try {
      const refreshed = await refreshAccessToken(refreshToken);
      accessToken = refreshed.access_token || refreshed;
      if (accessToken) {
        if (tokenData.token) {
          tokenData.token.access_token = accessToken;
          if (refreshed.id_token) tokenData.id_token = refreshed.id_token;
        } else {
          tokenData.access_token = accessToken;
          if (refreshed.id_token) tokenData.id_token = refreshed.id_token;
        }
        fs.writeFileSync(tokenFile, JSON.stringify(tokenData, null, 2), 'utf8');
        const res = await fetchQuotaEndpoints(accessToken);
        summary = res.summary;
        userQuota = res.userQuota;
      }
    } catch (_) {}
  }

  if (!summary && !userQuota) {
    if (noLicense) {
      return {
        cached_at: new Date().toISOString(),
        error: 'NO_LICENSE',
        gemini: null,
        claude: null
      };
    }
    return null;
  }

  const result = {
    cached_at: new Date().toISOString(),
    gemini: {},
    claude: {}
  };

  if (summary && Array.isArray(summary.groups)) {
    for (const g of summary.groups) {
      const gName = (g.displayName || '').toLowerCase();
      const isGemini = gName.includes('gemini');
      const isClaude = gName.includes('claude') || gName.includes('gpt');
      const targetGroup = isGemini ? result.gemini : (isClaude ? result.claude : null);

      if (targetGroup && Array.isArray(g.buckets)) {
        for (const b of g.buckets) {
          const win = (b.window || b.bucketId || '').toLowerCase();
          const fraction = b.remainingFraction !== undefined ? b.remainingFraction : (b.fractionalRemaining || 0);
          const resetsAt = b.resetTime || b.resetsAt || '';
          const pct = Math.round(fraction * 1000) / 10;
          const resetsIn = formatResetCountdown(resetsAt);

          if (win.includes('5h') || win.includes('5')) {
            targetGroup['5h'] = { pct, resets_in: resetsIn };
          } else {
            targetGroup['weekly'] = { pct, resets_in: resetsIn };
          }
        }
      }
    }
  } else if (summary && Array.isArray(summary.userQuotaBuckets)) {
    for (const b of summary.userQuotaBuckets) {
      const name = (b.name || '').toLowerCase();
      const fraction = b.fractionalRemaining !== undefined ? b.fractionalRemaining : 0;
      const resetsAt = b.resetsAt || '';
      const pct = Math.round(fraction * 1000) / 10;
      const resetsIn = formatResetCountdown(resetsAt);

      if (name.includes('gemini') || name.includes('default')) {
        if (name.includes('5h') || name.includes('five_hour')) {
          result.gemini['5h'] = { pct, resets_in: resetsIn };
        } else {
          result.gemini['weekly'] = { pct, resets_in: resetsIn };
        }
      } else if (name.includes('claude') || name.includes('gpt')) {
        if (name.includes('5h') || name.includes('five_hour')) {
          result.claude['5h'] = { pct, resets_in: resetsIn };
        } else {
          result.claude['weekly'] = { pct, resets_in: resetsIn };
        }
      }
    }
  }

  // Extract account-level weekly cycle reset anchor from summary if present
  let weeklyCycleReset = '';
  if (summary && Array.isArray(summary.groups)) {
    for (const g of summary.groups) {
      if (Array.isArray(g.buckets)) {
        const wb = g.buckets.find(b => (b.bucketId || b.window || '').toLowerCase().includes('weekly'));
        if (wb && (wb.resetTime || wb.resetsAt)) {
          weeklyCycleReset = formatResetCountdown(wb.resetTime || wb.resetsAt);
          break;
        }
      }
    }
  }

  // Parse live model quota from userQuota (detailed per-model buckets)
  if (userQuota && Array.isArray(userQuota.buckets)) {
    // Check for Gemini buckets
    const gemBucket = userQuota.buckets.find(b => (b.modelId || '').toLowerCase().includes('gemini'));
    if (gemBucket && (!result.gemini.weekly || result.gemini.weekly.unmetered)) {
      const fraction = gemBucket.remainingFraction !== undefined ? gemBucket.remainingFraction : 1;
      const pct = Math.round(fraction * 1000) / 10;
      const resetsIn = formatResetCountdown(gemBucket.resetTime || '');

      let isWeeklyExhausted = false;
      if (gemBucket.resetTime) {
        const diffMs = new Date(gemBucket.resetTime).getTime() - Date.now();
        if (diffMs > 5.5 * 3600 * 1000) {
          isWeeklyExhausted = true;
        }
      }

      if (isWeeklyExhausted) {
        // Account has exhausted short-term tokens and is governed by weekly recovery
        result.gemini.weekly = { pct, resets_in: resetsIn, unmetered: false };
        result.gemini['5h'] = { pct, resets_in: resetsIn, unmetered: false };
      } else {
        // 5-Hour rolling window is actively refilling short-term tokens
        result.gemini['5h'] = { pct, resets_in: resetsIn, unmetered: false };
        // Weekly limit reflects the true WTUS token percentage and account weekly cycle reset
        result.gemini.weekly = { pct, resets_in: weeklyCycleReset || resetsIn, unmetered: false };
      }
    }

    // Fallback for Claude if summary didn't return Claude
    const cldBucket = userQuota.buckets.find(b => (b.modelId || '').toLowerCase().includes('claude'));
    if (cldBucket && !result.claude.weekly) {
      const fraction = cldBucket.remainingFraction !== undefined ? cldBucket.remainingFraction : 1;
      const pct = Math.round(fraction * 1000) / 10;
      const resetsIn = formatResetCountdown(cldBucket.resetTime || '');
      result.claude.weekly = { pct, resets_in: weeklyCycleReset || resetsIn };
      result.claude['5h'] = { pct, resets_in: resetsIn };
    }
  }

  // If Gemini has no explicit rate-limit buckets returned anywhere, fallback to unmetered
  if (Object.keys(result.gemini).length === 0) {
    result.gemini.weekly = { pct: 100, resets_in: '', unmetered: true };
    result.gemini['5h'] = { pct: 100, resets_in: '', unmetered: true };
  }

  try {
    fs.writeFileSync(cacheFile, JSON.stringify(result, null, 2), 'utf8');
  } catch (_) {}

  return result;
}

function renderProgressBar(pct, width = 10) {
  if (pct === null || pct === undefined) {
    return `[${'░'.repeat(width)}]`;
  }
  const filled = Math.min(width, Math.max(0, Math.round((pct / 100) * width)));
  const empty = width - filled;
  let color = GREEN;
  if (pct < 20) color = RED;
  else if (pct < 50) color = YELLOW;

  return `${color}[${'█'.repeat(filled)}${'░'.repeat(empty)}]${NC}`;
}

function colorPct(pct) {
  if (pct === null || pct === undefined) return `${DIM}N/A${NC}`;
  let color = GREEN;
  if (pct < 20) color = RED;
  else if (pct < 50) color = YELLOW;
  return `${color}${pct.toFixed(1).padStart(5)}%${NC}`;
}

module.exports = {
  getTokenEmail,
  getTokenExpiry,
  getProfileQuota,
  renderProgressBar,
  colorPct
};
