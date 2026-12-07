/**
 * Universal Antigravity Auth Vault
 * Core Vault Operations (Save, Switch, List, Quota, Detach, Interactive Picker)
 */

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const {
  PROFILES_DIR,
  ACTIVE_TOKEN,
  ACTIVE_CREDS,
  ACTIVE_ACCOUNTS,
  IDE_STORAGE,
  APP_STORAGE,
  CLI_DIR,
  GEMINI_DIR,
  PLATFORM,
  IS_WIN,
  GREEN,
  BLUE,
  YELLOW,
  RED,
  CYAN,
  MAGENTA,
  BOLD,
  DIM,
  NC,
  ensureVaultDirs
} = require('./config');
const { keyringRead, keyringSync, keyringDelete } = require('./keyring');
const { readSurfaceState, writeSurfaceState, isProcActive } = require('./surfaces');
const { getTokenEmail, getTokenExpiry, getProfileQuota, renderProgressBar, colorPct } = require('./quota');
const { getDbConfig, cliDbPush, cliDbAutoPull } = require('./db');

function getVaultProfiles() {
  if (!fs.existsSync(PROFILES_DIR)) return [];
  return fs.readdirSync(PROFILES_DIR)
    .filter(d => {
      const p = path.join(PROFILES_DIR, d);
      if (!fs.statSync(p).isDirectory()) return false;
      const hasAg = fs.existsSync(path.join(p, 'antigravity-oauth-token'));
      return hasAg;
    })
    .sort();
}

function getProfileType(profileName) {
  return 'antigravity';
}

async function cmdCurrent() {
  console.log(`${BOLD}${CYAN}=== Universal Antigravity Active Sessions ===${NC}`);
  console.log(`Platform:       ${BOLD}${PLATFORM}${NC}\n`);

  // 1. Antigravity Session Status
  console.log(`${BOLD}${MAGENTA}--- Google Antigravity Session ---${NC}`);
  let agEmail = '';
  let agExp = '';
  let agSrc = '';

  if (fs.existsSync(ACTIVE_TOKEN)) {
    agEmail = getTokenEmail(ACTIVE_TOKEN);
    agExp = getTokenExpiry(ACTIVE_TOKEN);
    agSrc = `File (${ACTIVE_TOKEN})`;
  } else {
    agEmail = getTokenEmail('keychain');
    if (agEmail) {
      agExp = getTokenExpiry('keychain');
      agSrc = 'OS Keyring (service: gemini, account: antigravity)';
    }
  }

  if (!agEmail) {
    console.log(`${YELLOW}Status:${NC} Detached / No active Antigravity session found.`);
  } else {
    console.log(`${GREEN}Active Account:${NC} ${BOLD}${agEmail}${NC}`);
    if (agExp) console.log(`Token Expiry:   ${agExp}`);
    console.log(`Storage Source: ${agSrc}`);

    console.log(`\nRuntime Surfaces:`);
    if (fs.existsSync(ACTIVE_TOKEN)) {
      console.log(`  • ${GREEN}✔ CLI (agy):${NC} Active in ${ACTIVE_TOKEN}`);
    } else {
      console.log(`  • ${YELLOW}○ CLI (agy):${NC} Detached`);
    }

    if (IDE_STORAGE && fs.existsSync(IDE_STORAGE)) {
      console.log(`  • ${GREEN}✔ IDE:${NC} Storage connected (${IDE_STORAGE})`);
    } else {
      console.log(`  • ${DIM}○ IDE:${NC} Not installed or default DB not found`);
    }

    if (APP_STORAGE && fs.existsSync(APP_STORAGE)) {
      console.log(`  • ${GREEN}✔ 2.0 Desktop:${NC} Storage connected (${APP_STORAGE})`);
    } else {
      console.log(`  • ${DIM}○ 2.0 Desktop:${NC} Not installed or default DB not found`);
    }

    const pdir = path.join(PROFILES_DIR, agEmail);
    if (fs.existsSync(pdir)) {
      const q = await getProfileQuota(pdir, false);
      if (q) {
        console.log(`\n${BOLD}AI Quota Limits:${NC}`);
        const gw = q.gemini?.weekly || {};
        const g5 = q.gemini?.['5h'] || {};
        const cw = q.claude?.weekly || {};
        const c5 = q.claude?.['5h'] || {};

        if (gw.unmetered) {
          console.log(`  Gemini: ${renderProgressBar(100, 8)} ${GREEN}Unlimited (Unmetered Standard Tier)${NC}`);
        } else {
          const g5Res = g5.resets_in ? ` ${DIM}(resets: ${g5.resets_in})${NC}` : '';
          const gwRes = gw.resets_in ? ` ${DIM}(resets: ${gw.resets_in})${NC}` : '';
          console.log(`  Gemini: 5h: ${renderProgressBar(g5.pct, 8)} ${colorPct(g5.pct)}${g5Res} | Wk: ${renderProgressBar(gw.pct, 8)} ${colorPct(gw.pct)}${gwRes}`);
        }

        const c5Res = c5.resets_in ? ` ${DIM}(resets: ${c5.resets_in})${NC}` : '';
        const cwRes = cw.resets_in ? ` ${DIM}(resets: ${cw.resets_in})${NC}` : '';
        console.log(`  Claude: 5h: ${renderProgressBar(c5.pct, 8)} ${colorPct(c5.pct)}${c5Res} | Wk: ${renderProgressBar(cw.pct, 8)} ${colorPct(cw.pct)}${cwRes}`);
      }
    }
  }
}

async function pickSaveInteractive(candidates) {
  if (!process.stdin.isTTY || candidates.length === 0) {
    return candidates[0] || null;
  }

  let selected = 0;
  return new Promise((resolve) => {
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding('utf8');
    process.stderr.write('\x1b[?25l');

    let lastRenderedLines = 0;

    function render() {
      if (lastRenderedLines > 0) {
        process.stderr.write(`\x1b[${lastRenderedLines}A`);
      }

      let out = '\r\x1b[K\x1b[1;36mSelect Active Session to Save (↑/↓ arrow keys, Enter to save, q to cancel):\x1b[0m\n\r';
      for (let i = 0; i < candidates.length; i++) {
        const c = candidates[i];
        const statusBadge = c.alreadySaved
          ? ` ${YELLOW}[ALREADY SAVED]${NC}`
          : ` ${GREEN}[NEW]${NC}`;
        if (i === selected) {
          out += `\r\x1b[K  ${GREEN}${BOLD}▶ [${i + 1}] ${c.email}${NC} ${DIM}(${c.source})${NC}${statusBadge}\n\r`;
        } else {
          out += `\r\x1b[K    ${DIM}[${i + 1}]${NC} ${c.email} ${DIM}(${c.source})${NC}${statusBadge}\n\r`;
        }
      }

      process.stderr.write(out);
      lastRenderedLines = out.split('\n').length - 1;
    }

    render();

    function cleanup() {
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdin.removeListener('data', onKey);
      process.stderr.write('\x1b[?25h\n');
    }

    function onKey(key) {
      if (key === '\u0003' || key === 'q' || key === 'Q' || key === '\u001b') {
        cleanup();
        resolve(null);
        return;
      }
      if (key === '\r' || key === '\n') {
        cleanup();
        resolve(candidates[selected]);
        return;
      }
      if (key === '\u001b[A' || key === 'k') {
        selected = (selected - 1 + candidates.length) % candidates.length;
        render();
      } else if (key === '\u001b[B' || key === 'j') {
        selected = (selected + 1) % candidates.length;
        render();
      } else if (key >= '1' && key <= '9') {
        const idx = parseInt(key, 10) - 1;
        if (idx < candidates.length) {
          cleanup();
          resolve(candidates[idx]);
        }
      }
    }

    process.stdin.on('data', onKey);
  });
}

async function cmdSave(targetName, toolChoice = 'auto') {
  ensureVaultDirs();

  if (targetName && targetName.startsWith('-')) {
    console.log(`${RED}Error:${NC} Invalid profile name '${targetName}'. Flags cannot be used as profile names.`);
    process.exit(1);
  }

  // Discover available active Antigravity sessions
  const candidates = [];
  const seenEmails = new Set();

  if (fs.existsSync(ACTIVE_TOKEN)) {
    const email = getTokenEmail(ACTIVE_TOKEN);
    if (email && !seenEmails.has(email)) {
      seenEmails.add(email);
      candidates.push({
        email,
        source: 'CLI token',
        alreadySaved: fs.existsSync(path.join(PROFILES_DIR, email, 'antigravity-oauth-token'))
      });
    }
  }

  const krEmail = getTokenEmail('keychain');
  if (krEmail && !seenEmails.has(krEmail)) {
    seenEmails.add(krEmail);
    candidates.push({
      email: krEmail,
      source: 'OS keyring',
      alreadySaved: fs.existsSync(path.join(PROFILES_DIR, krEmail, 'antigravity-oauth-token'))
    });
  }

  if (candidates.length === 0 && !fs.existsSync(ACTIVE_TOKEN)) {
    console.log(`${RED}Error:${NC} No active Antigravity session found to save.`);
    process.exit(1);
  }

  let profileName = targetName;
  if (!profileName) {
    if (process.stdin.isTTY && candidates.length > 0) {
      const picked = await pickSaveInteractive(candidates);
      if (!picked) {
        console.log(`${DIM}Save cancelled.${NC}`);
        return;
      }
      profileName = picked.email;
    } else if (candidates.length > 0) {
      profileName = candidates[0].email;
    }
  }

  if (!profileName) {
    console.log(`${RED}Error:${NC} Could not auto-detect session email. Specify name: ag-auth save <name>`);
    process.exit(1);
  }

  const profilePath = path.join(PROFILES_DIR, profileName);
  const existingTokenFile = path.join(profilePath, 'antigravity-oauth-token');

  // Prevent saving the exact same session twice
  const currentRawToken = fs.existsSync(ACTIVE_TOKEN)
    ? fs.readFileSync(ACTIVE_TOKEN, 'utf8').trim()
    : (keyringRead() || '').trim();

  if (fs.existsSync(existingTokenFile)) {
    try {
      const existingRaw = fs.readFileSync(existingTokenFile, 'utf8').trim();
      if (existingRaw === currentRawToken) {
        console.log(`${YELLOW}ℹ Session for '${BOLD}${profileName}${NC}${YELLOW}' is already saved in vault (skipped duplicate).${NC}`);
        return;
      }
    } catch (_) {}
  }

  fs.mkdirSync(profilePath, { recursive: true });
  if (!IS_WIN) {
    try { fs.chmodSync(profilePath, 0o700); } catch (_) {}
  }

  const captured = [];

  // Save Antigravity session
  if (true) {
    if (fs.existsSync(ACTIVE_TOKEN)) {
      fs.copyFileSync(ACTIVE_TOKEN, path.join(profilePath, 'antigravity-oauth-token'));
    } else {
      const raw = keyringRead();
      fs.writeFileSync(path.join(profilePath, 'antigravity-oauth-token'), raw, 'utf8');
    }
    if (fs.existsSync(ACTIVE_CREDS)) {
      fs.copyFileSync(ACTIVE_CREDS, path.join(profilePath, 'oauth_creds.json'));
    }
    if (fs.existsSync(ACTIVE_ACCOUNTS)) {
      fs.copyFileSync(ACTIVE_ACCOUNTS, path.join(profilePath, 'google_accounts.json'));
    }
    if (IDE_STORAGE && fs.existsSync(IDE_STORAGE)) {
      const state = readSurfaceState(IDE_STORAGE);
      if (state) fs.writeFileSync(path.join(profilePath, 'ide_state.json'), JSON.stringify(state, null, 2), 'utf8');
    }
    if (APP_STORAGE && fs.existsSync(APP_STORAGE)) {
      const state = readSurfaceState(APP_STORAGE);
      if (state) fs.writeFileSync(path.join(profilePath, 'app_state.json'), JSON.stringify(state, null, 2), 'utf8');
    }
    captured.push('Antigravity (CLI, IDE, 2.0)');
  }

  const meta = {
    profile: profileName,
    ag_email: profileName,
    platform: PLATFORM,
    tool: 'antigravity',
    saved_at: new Date().toISOString()
  };
  fs.writeFileSync(path.join(profilePath, 'profile.json'), JSON.stringify(meta, null, 2), 'utf8');

  console.log(`${GREEN}✔ Profile successfully saved to vault:${NC} ${BOLD}${profileName}${NC}`);
  console.log(`  Vault location: ${profilePath}`);
  console.log(`  Providers captured: ${GREEN}${captured.join(' + ')}${NC}`);

  // Auto-sync push if configured
  if (getDbConfig()) {
    console.log(`  ${CYAN}☁ Auto-syncing profile to team cloud vault...${NC}`);
    try {
      await cliDbPush();
      console.log(`  ${GREEN}✔ Profile synced to team database!${NC}`);
    } catch (_) {}
  }
}

async function cmdSwitch(target, surfaceChoice = 'all', toolChoice = 'auto') {
  ensureVaultDirs();
  await cliDbAutoPull(true);

  let selected = target;
  if (!selected) {
    selected = await pickInteractive();
    if (!selected) process.exit(0);
  }

  const profilePath = path.join(PROFILES_DIR, selected);
  if (!fs.existsSync(profilePath)) {
    console.log(`${RED}Error:${NC} Profile '${selected}' does not exist in vault.`);
    await cmdList();
    process.exit(1);
  }

  const switchAg = (toolChoice === 'all' || toolChoice === 'antigravity' || toolChoice === 'auto');

  // Auto-preserve active Antigravity session if switching Antigravity
  if (switchAg) {
    const currentEmail = getTokenEmail(ACTIVE_TOKEN);
    if (currentEmail && currentEmail !== selected) {
      try { await cmdSave(currentEmail, 'antigravity'); } catch (_) {}
    }
  }

  const restored = [];

  // 1. Switch Antigravity Surfaces
  if (switchAg) {
    const tokenFile = path.join(profilePath, 'antigravity-oauth-token');
    if (fs.existsSync(tokenFile)) {
      if (surfaceChoice === 'all' || surfaceChoice === 'cli') {
        fs.mkdirSync(CLI_DIR, { recursive: true });
        fs.copyFileSync(tokenFile, ACTIVE_TOKEN);
        keyringSync(ACTIVE_TOKEN);

        const credsFile = path.join(profilePath, 'oauth_creds.json');
        if (fs.existsSync(credsFile)) fs.copyFileSync(credsFile, ACTIVE_CREDS);
        const accsFile = path.join(profilePath, 'google_accounts.json');
        if (fs.existsSync(accsFile)) fs.copyFileSync(accsFile, ACTIVE_ACCOUNTS);
        restored.push('Antigravity CLI');
      }

      if ((surfaceChoice === 'all' || surfaceChoice === 'ide') && IDE_STORAGE && fs.existsSync(IDE_STORAGE)) {
        const ideStatePath = path.join(profilePath, 'ide_state.json');
        if (fs.existsSync(ideStatePath)) {
          try {
            const state = JSON.parse(fs.readFileSync(ideStatePath, 'utf8'));
            writeSurfaceState(IDE_STORAGE, state);
          } catch (_) {}
        }
        if (isProcActive('Antigravity IDE')) {
          console.log(`  ${YELLOW}ℹ Antigravity IDE is running. Reload window (Cmd/Ctrl+Shift+P -> 'Reload Window') to apply session.${NC}`);
        }
        restored.push('Antigravity IDE');
      }

      if ((surfaceChoice === 'all' || surfaceChoice === 'app') && APP_STORAGE && fs.existsSync(APP_STORAGE)) {
        const appStatePath = path.join(profilePath, 'app_state.json');
        if (fs.existsSync(appStatePath)) {
          try {
            const state = JSON.parse(fs.readFileSync(appStatePath, 'utf8'));
            writeSurfaceState(APP_STORAGE, state);
          } catch (_) {}
        }
        if (isProcActive('Antigravity')) {
          console.log(`  ${YELLOW}ℹ Antigravity 2.0 Desktop App is running. Restart app to apply session.${NC}`);
        }
        restored.push('Antigravity 2.0 Desktop');
      }
    }
  }

  console.log(`${GREEN}✔ Successfully switched to profile:${NC} ${BOLD}${selected}${NC}`);
  console.log(`  Restored surfaces: ${GREEN}${restored.join(', ')}${NC}`);
  await cmdCurrent();
}

async function cmdList(refresh = false) {
  ensureVaultDirs();
  await cliDbAutoPull(true);

  const profiles = getVaultProfiles();
  const activeAgEmail = getTokenEmail(ACTIVE_TOKEN);

  console.log(`${BOLD}${CYAN}=== Vaulted Antigravity Profiles & Quotas ===${NC}\n`);
  if (profiles.length === 0) {
    console.log(`${YELLOW}No profiles found in vault.${NC}`);
    console.log(`Run '${BOLD}ag-auth save${NC}' to archive your active session.`);
    return;
  }

  // Concurrently prefetch quotas for high performance
  const quotaMap = {};
  await Promise.all(profiles.map(async (p) => {
    const pdir = path.join(PROFILES_DIR, p);
    try {
      quotaMap[p] = await getProfileQuota(pdir, refresh);
    } catch (_) {
      quotaMap[p] = null;
    }
  }));

  for (const p of profiles) {
    const pdir = path.join(PROFILES_DIR, p);
    const isActive = p === activeAgEmail;
    const marker = isActive ? `${GREEN}${BOLD}▶ ${NC}` : '  ';
    const tag = isActive ? ` ${GREEN}[ACTIVE]${NC}` : '';

    const badge = `${BLUE}[Antigravity]${NC}`;

    console.log(`${marker}${BOLD}${p}${NC}${tag} ${badge}`);

    const q = quotaMap[p];
    if (q?.error === 'NO_LICENSE') {
      console.log(`      Quota:   ${DIM}Free / Unlicensed Tier (no Cloud Code license)${NC}`);
    } else if (q) {
      if (q.gemini || q.claude) {
        const gw = q.gemini?.weekly || {};
        const g5 = q.gemini?.['5h'] || {};
        const cw = q.claude?.weekly || {};
        const c5 = q.claude?.['5h'] || {};

        if (gw.unmetered) {
          console.log(`      Gemini:  ${renderProgressBar(100, 8)} ${GREEN}Unlimited (Unmetered Standard Tier)${NC}`);
        } else {
          const g5Res = g5.resets_in ? ` ${DIM}(resets: ${g5.resets_in})${NC}` : '';
          const gwRes = gw.resets_in ? ` ${DIM}(resets: ${gw.resets_in})${NC}` : '';
          console.log(`      Gemini:  5h: ${renderProgressBar(g5.pct, 8)} ${colorPct(g5.pct)}${g5Res} | Wk: ${renderProgressBar(gw.pct, 8)} ${colorPct(gw.pct)}${gwRes}`);
        }

        const c5Res = c5.resets_in ? ` ${DIM}(resets: ${c5.resets_in})${NC}` : '';
        const cwRes = cw.resets_in ? ` ${DIM}(resets: ${cw.resets_in})${NC}` : '';
        console.log(`      Claude:  5h: ${renderProgressBar(c5.pct, 8)} ${colorPct(c5.pct)}${c5Res} | Wk: ${renderProgressBar(cw.pct, 8)} ${colorPct(cw.pct)}${cwRes}`);
      }
    }

    const agTokenFile = path.join(pdir, 'antigravity-oauth-token');
    if (fs.existsSync(agTokenFile)) {
      const exp = getTokenExpiry(agTokenFile);
      if (exp) console.log(`      AG Token Expiry: ${exp}`);
    }
    console.log('');
  }
}

function printProfileQuotaCard(p, q, pType, isActive, indent = '  ') {
  const activeBadge = isActive ? ` ${GREEN}${BOLD}[ACTIVE]${NC}` : '';
  const badge = `${BLUE}[Antigravity]${NC}`;

  console.log(`${indent}${BOLD}${CYAN}▶ ${p}${NC}${activeBadge} ${badge}`);

  if (!q) {
    console.log(`${indent}    ${YELLOW}Could not retrieve quota details.${NC}\n`);
    return;
  }
  if (q.error === 'NO_LICENSE') {
    console.log(`${indent}    ${DIM}Free / Unlicensed Tier (Cloud Code license required for quota API)${NC}\n`);
    return;
  }

  if (q.gemini || q.claude) {
    const gw = q.gemini?.weekly || {};
    const g5 = q.gemini?.['5h'] || {};
    const cw = q.claude?.weekly || {};
    const c5 = q.claude?.['5h'] || {};

    console.log(`${indent}    ${BOLD}${BLUE}• Google Gemini Models:${NC}`);
    if (gw.unmetered) {
      console.log(`${indent}        Status:        ${GREEN}${BOLD}Unlimited Capacity${NC} (Unmetered Standard Tier)`);
    } else {
      const g5Res = g5.resets_in ? ` (resets: ${g5.resets_in})` : '';
      const gwRes = gw.resets_in ? ` (resets: ${gw.resets_in})` : '';
      console.log(`${indent}        5-Hour Window: ${renderProgressBar(g5.pct, 12)} ${colorPct(g5.pct)}${g5Res}`);
      console.log(`${indent}        Weekly Limit:  ${renderProgressBar(gw.pct, 12)} ${colorPct(gw.pct)}${gwRes}`);
    }

    console.log(`${indent}    ${BOLD}${MAGENTA}• Claude & GPT Models (Code / Reasoning):${NC}`);
    const c5Res = c5.resets_in ? ` (resets: ${c5.resets_in})` : '';
    const cwRes = cw.resets_in ? ` (resets: ${cw.resets_in})` : '';
    console.log(`${indent}        5-Hour Window: ${renderProgressBar(c5.pct, 12)} ${colorPct(c5.pct)}${c5Res}`);
    console.log(`${indent}        Weekly Limit:  ${renderProgressBar(cw.pct, 12)} ${colorPct(cw.pct)}${cwRes}`);
  }
}

async function cmdQuota(targetProfile, refresh = true) {
  ensureVaultDirs();
  const activeAgEmail = getTokenEmail(ACTIVE_TOKEN);

  const profiles = getVaultProfiles();
  if (profiles.length === 0) {
    console.log(`${YELLOW}No profiles found in vault.${NC}`);
    return;
  }

  // If a specific profile was requested
  if (targetProfile && targetProfile !== 'all') {
    const pdir = path.join(PROFILES_DIR, targetProfile);
    if (!fs.existsSync(pdir)) {
      console.log(`${RED}Error:${NC} Profile '${targetProfile}' not found in vault.`);
      return;
    }
    const pType = getProfileType(targetProfile);
    const isActive = (targetProfile === activeAgEmail);
    console.log(`${BOLD}${CYAN}=== AI Quota & Plan Dashboard ===${NC}`);
    console.log(`${DIM}Fetching fresh live limits from Google Cloud Code...${NC}\n`);
    const q = await getProfileQuota(pdir, refresh);
    printProfileQuotaCard(targetProfile, q, pType, isActive, '  ');
    console.log('');
    return;
  }

  // Otherwise, refresh and display ALL AI agent profiles in vault
  console.log(`${BOLD}${CYAN}=== Live AI Quotas & Limits (All Agents Freshly Updated) ===${NC}`);
  console.log(`${DIM}Connecting to Google Cloud Code PA to update latest limits across all agents...${NC}\n`);

  for (const p of profiles) {
    const pdir = path.join(PROFILES_DIR, p);
    const pType = getProfileType(p);
    const isActive = (p === activeAgEmail);
    const q = await getProfileQuota(pdir, refresh);
    printProfileQuotaCard(p, q, pType, isActive, '  ');
    console.log('');
  }
}

async function cmdDetach(surfaceChoice = 'all', toolChoice = 'all') {
  ensureVaultDirs();
  console.log(`${YELLOW}Preparing to detach session (surfaces: ${surfaceChoice}, tool: ${toolChoice})...${NC}`);

  const email = getTokenEmail(ACTIVE_TOKEN);
  if (email && (toolChoice === 'all' || toolChoice === 'antigravity')) {
    console.log(`1. Auto-saving active Antigravity session for '${BOLD}${email}${NC}'...`);
    await cmdSave(email, 'antigravity');
  }

  // Detach Antigravity
  if (toolChoice === 'all' || toolChoice === 'antigravity') {
    if (surfaceChoice === 'all' || surfaceChoice === 'cli') {
      console.log(`Removing CLI active token: ${ACTIVE_TOKEN}...`);
      try { fs.unlinkSync(ACTIVE_TOKEN); } catch (_) {}
      console.log('Clearing OS Keyring entry (gemini/antigravity)...');
      keyringDelete();
    }

    const emptyState = {
      'antigravityUnifiedStateSync.oauthToken': '',
      'antigravityUnifiedStateSync.userStatus': '',
      'antigravityAuthStatus': null
    };

    if ((surfaceChoice === 'all' || surfaceChoice === 'ide') && IDE_STORAGE && fs.existsSync(IDE_STORAGE)) {
      writeSurfaceState(IDE_STORAGE, emptyState);
    }
    if ((surfaceChoice === 'all' || surfaceChoice === 'app') && APP_STORAGE && fs.existsSync(APP_STORAGE)) {
      writeSurfaceState(APP_STORAGE, emptyState);
    }
  }

  console.log(`${GREEN}✔ Active session(s) successfully detached!${NC}`);
  console.log(`\n${BOLD}${CYAN}Next Steps to Authenticate New Account:${NC}`);
  console.log(`  • Antigravity: Launch CLI (agy) or IDE -> OAuth login -> ${BOLD}ag-auth save${NC}`);
  console.log(`  • Instant Switcher: ${BOLD}@${NC}`);
}

function cmdDelete(target) {
  ensureVaultDirs();
  if (!target) {
    console.log(`${RED}Error:${NC} Specify profile to delete: ag-auth delete <profile>`);
    return;
  }
  const pdir = path.join(PROFILES_DIR, target);
  if (!fs.existsSync(pdir)) {
    console.log(`${RED}Error:${NC} Profile '${target}' does not exist.`);
    return;
  }
  fs.rmSync(pdir, { recursive: true, force: true });
  console.log(`${GREEN}✔ Profile '${target}' removed from vault.${NC}`);
}

async function pickInteractive() {
  ensureVaultDirs();
  await cliDbAutoPull(true);

  const profiles = getVaultProfiles();
  if (profiles.length === 0) {
    console.log(`${YELLOW}No saved profiles found in vault.${NC}`);
    return null;
  }

  const activeAgEmail = getTokenEmail(ACTIVE_TOKEN);

  const items = await Promise.all(profiles.map(async (p) => {
    const pdir = path.join(PROFILES_DIR, p);
    const pType = getProfileType(p);
    const q = await getProfileQuota(pdir, false).catch(() => null);
    return { name: p, pType, q };
  }));

  if (!process.stdin.isTTY) {
    return items[0].name;
  }

  const maxNameLen = Math.max(...items.map(it => it.name.length), 22);

  function formatRowQuota(item) {
    const q = item.q;
    if (q?.error === 'NO_LICENSE') return `${DIM}Free / Unlicensed${NC}`;
    if (!q) return `${DIM}Quota unavailable${NC}`;

    const parts = [];
    if (q.gemini) {
      const gw = q.gemini.weekly || {};
      const g5 = q.gemini['5h'] || {};
      if (gw.unmetered) {
        parts.push(`${CYAN}Gem:${NC} ${GREEN}100%${NC}`);
      } else {
        const pct = gw.pct !== undefined ? gw.pct : (g5.pct !== undefined ? g5.pct : 100);
        let res = '';
        if (pct < 100) {
          const timer = g5.resets_in || gw.resets_in || '';
          if (timer) res = ` ${DIM}(${timer})${NC}`;
        }
        parts.push(`${CYAN}Gem:${NC} ${colorPct(pct)}${res}`);
      }
    }
    if (q.claude) {
      const cw = q.claude.weekly || {};
      const c5 = q.claude['5h'] || {};
      const minCld = Math.min(cw.pct ?? 100, c5.pct ?? 100);
      let res = '';
      if (minCld < 100) {
        const timer = c5.resets_in || cw.resets_in || '';
        if (timer) res = ` ${DIM}(${timer})${NC}`;
      }
      parts.push(`${MAGENTA}Cld:${NC} ${colorPct(minCld)}${res}`);
    }
    return parts.join('   ');
  }

  let selected = 0;
  for (let i = 0; i < items.length; i++) {
    if (items[i].name !== activeAgEmail) {
      selected = i;
      break;
    }
  }

  return new Promise((resolve) => {
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding('utf8');
    process.stderr.write('\x1b[?25l'); // Hide cursor

    let lastRenderedLines = 0;

    function render() {
      if (lastRenderedLines > 0) {
        process.stderr.write(`\x1b[${lastRenderedLines}A`);
      }

      let out = '\r\x1b[K\x1b[1;36mSelect Vault Account (↑/↓ arrow keys, Enter to switch, 1-9 direct, q to cancel):\x1b[0m\n\r';

      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const isActive = (item.name === activeAgEmail) ? ` ${GREEN}${BOLD}[ACTIVE]${NC}` : '';
        const paddedName = item.name.padEnd(maxNameLen + 1);
        const quotaSummary = formatRowQuota(item);

        if (i === selected) {
          out += `\r\x1b[K  ${GREEN}${BOLD}▶ [${i + 1}] ${paddedName}${NC} ${quotaSummary}${isActive}\n\r`;
        } else {
          out += `\r\x1b[K    ${DIM}[${i + 1}]${NC} ${paddedName} ${quotaSummary}${isActive}\n\r`;
        }
      }

      // Details Card for currently selected item
      const selItem = items[selected];
      const sq = selItem.q;
      const sep = `${DIM}${'─'.repeat(74)}${NC}`;
      out += `\r\x1b[K  ${sep}\n\r`;

      const badge = `${BLUE}Google Antigravity${NC}`;

      out += `\r\x1b[K  ${BOLD}${CYAN}Details for ${selItem.name}${NC} ${DIM}(${badge}${DIM}):${NC}\n\r`;

      if (sq?.gemini || sq?.claude) {
        if (sq.gemini) {
          const gw = sq.gemini.weekly || {};
          const g5 = sq.gemini['5h'] || {};
          if (gw.unmetered) {
            out += `\r\x1b[K    ${BLUE}• Gemini:${NC}  ${renderProgressBar(100, 8)} ${GREEN}Unlimited Capacity${NC} (Unmetered Standard Tier)\n\r`;
          } else {
            const g5Res = g5.resets_in ? ` ${DIM}(resets: ${g5.resets_in})${NC}` : '';
            const gwRes = gw.resets_in ? ` ${DIM}(resets: ${gw.resets_in})${NC}` : '';
            out += `\r\x1b[K    ${BLUE}• Gemini:${NC}  5-Hour: ${renderProgressBar(g5.pct, 8)} ${colorPct(g5.pct)}${g5Res} | Weekly: ${renderProgressBar(gw.pct, 8)} ${colorPct(gw.pct)}${gwRes}\n\r`;
          }
        }
        if (sq.claude) {
          const cw = sq.claude.weekly || {};
          const c5 = sq.claude['5h'] || {};
          const c5Res = c5.resets_in ? ` ${DIM}(resets: ${c5.resets_in})${NC}` : '';
          const cwRes = cw.resets_in ? ` ${DIM}(resets: ${cw.resets_in})${NC}` : '';
          out += `\r\x1b[K    ${MAGENTA}• Claude:${NC}  5-Hour: ${renderProgressBar(c5.pct, 8)} ${colorPct(c5.pct)}${c5Res} | Weekly: ${renderProgressBar(cw.pct, 8)} ${colorPct(cw.pct)}${cwRes}\n\r`;
        }
      }
      out += `\r\x1b[K  ${sep}\n\r`;

      lastRenderedLines = (out.match(/\n/g) || []).length;
      process.stderr.write(out);
    }

    render();

    function cleanup() {
      process.stdin.removeListener('data', onData);
      process.stdin.setRawMode(false);
      process.stdin.pause();
      if (lastRenderedLines > 0) {
        process.stderr.write(`\x1b[${lastRenderedLines}A`);
        for (let i = 0; i < lastRenderedLines; i++) {
          process.stderr.write('\r\x1b[K\n');
        }
        process.stderr.write(`\x1b[${lastRenderedLines}A\r\x1b[K`);
      }
      process.stderr.write('\x1b[?25h'); // Restore cursor
    }

    function onData(key) {
      if (key === '\u001b[A' || key === '\u001bOA' || key === 'k') { // UP
        selected = (selected - 1 + items.length) % items.length;
        render();
      } else if (key === '\u001b[B' || key === '\u001bOB' || key === 'j') { // DOWN
        selected = (selected + 1) % items.length;
        render();
      } else if (key === '\r' || key === '\n') { // ENTER
        cleanup();
        resolve(items[selected].name);
      } else if (key >= '1' && key <= '9') {
        const num = parseInt(key, 10);
        if (num >= 1 && num <= items.length) {
          selected = num - 1;
          cleanup();
          resolve(items[selected].name);
        }
      } else if (key === '\u0003' || key.toLowerCase() === 'q') { // Ctrl+C or q
        cleanup();
        resolve(null);
      }
    }

    process.stdin.on('data', onData);
  });
}

module.exports = {
  getVaultProfiles,
  getProfileType,
  cmdCurrent,
  cmdSave,
  cmdSwitch,
  cmdList,
  cmdQuota,
  cmdDetach,
  cmdDelete,
  pickInteractive
};
