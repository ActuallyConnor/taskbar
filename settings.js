// Everything the Settings page can change, saved in config.json. The token is encrypted on disk (see main.js);
// these functions work on the plain values, so they can be tested without Electron.

// The AI command line tools one of which can be the preferred reviewer
const PROVIDERS = ['claude', 'codex']

export const DEFAULTS = { host: 'https://gitlab.com', token: '', claude: true, codex: true, preferred: 'claude', auto: true, sound: true }

// A provider name, or the fallback when it is missing or not one we know
const provider = (value, fallback) => PROVIDERS.includes(value) ? value : fallback

// The tool an automatic review runs: the preferred one, or the other when that one is turned off.
// null when both are off, so there is nothing to review with.
export const reviewer = s => s[s.preferred] ? s.preferred : PROVIDERS.find(p => s[p]) ?? null

// What was read from disk → full settings, filling in anything missing. Old config files only had host and token.
export const withDefaults = saved => ({
  host: saved?.host || DEFAULTS.host,
  token: typeof saved?.token === 'string' ? saved.token : '',
  claude: saved?.claude ?? DEFAULTS.claude,
  codex: saved?.codex ?? DEFAULTS.codex,
  preferred: provider(saved?.preferred, DEFAULTS.preferred),
  auto: saved?.auto ?? DEFAULTS.auto,
  sound: saved?.sound ?? DEFAULTS.sound,
})

// Applies the page's changes to the saved settings. The page sends an empty token to mean "keep the saved one",
// so you can change a switch without typing the token again. Throws when the result would not work.
export function merge(old, patch = {}) {
  const next = {
    host: patch.host ?? old.host,
    token: patch.token?.trim() || old.token,
    claude: patch.claude ?? old.claude,
    codex: patch.codex ?? old.codex,
    // kept even when that tool is turned off, so turning it back on restores the preference
    preferred: provider(patch.preferred ?? old.preferred, old.preferred),
    auto: patch.auto ?? old.auto,
    sound: patch.sound ?? old.sound,
  }
  let url
  try { url = new URL(next.host) } catch { throw new Error('GitLab URL is not valid, e.g. https://gitlab.com') }
  if (url.protocol !== 'https:') throw new Error('Host must use https://')
  if (!next.token) throw new Error('Token is required')
  return { ...next, host: url.origin, claude: !!next.claude, codex: !!next.codex, auto: !!next.auto, sound: !!next.sound }
}

// What the page is told. The token never goes back to the page; it only needs to know one is saved.
export const forPage = s => ({ host: s.host, hasToken: !!s.token, claude: s.claude, codex: s.codex, preferred: s.preferred, auto: s.auto, sound: s.sound })
