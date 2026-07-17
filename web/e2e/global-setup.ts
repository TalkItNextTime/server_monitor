import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { webcrypto as crypto } from 'node:crypto'

// Resolve repo paths relative to web/.
const repoRoot = join(process.cwd(), '..')
const goBin = process.env.SM_GO ?? 'C:/Users/Admin/go-sdk/go/bin/go.exe'
const PORT = Number(process.env.SM_E2E_PORT ?? 18091)

// ed25519 public key (32 bytes) base64 for enrollment; the private key is
// unused by these UI tests (the server only stores the public key).
async function genPubKeyB64(): Promise<string> {
  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])
  const raw = await crypto.subtle.exportKey('raw', pair.publicKey)
  return Buffer.from(new Uint8Array(raw)).toString('base64')
}

export default async function globalSetup() {
  const workDir = mkdtempSync(join(tmpdir(), 'sm-pw-'))
  const dbPath = join(workDir, 'e2e.db').replace(/\\/g, '/')
  const cfgPath = join(workDir, 'server.yaml')
  const serverBin = join(repoRoot, 'bin', 'sm-pw-server.exe')
  const password = 'PlaywrightAdmin!23'

  writeFileSync(
    cfgPath,
    [
      `listen_addr: 127.0.0.1:${PORT}`,
      `db_path: ${dbPath}`,
      'master_key: AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
      'public_url: https://sm.example.test',
      '',
    ].join('\n'),
  )

  // 1. Build the server binary with the freshly built SPA embedded.
  run(goBin, ['build', '-o', serverBin, './cmd/server'], repoRoot)

  // 2. Initialize the single admin (password via stdin).
  const init = spawnSync(serverBin, ['init-admin', '--config', cfgPath, '--password-stdin'], {
    input: password,
    encoding: 'utf-8',
  })
  if (init.status !== 0) {
    throw new Error(`init-admin failed: ${init.stderr || init.stdout}`)
  }

  // 3. Start the server.
  const child = spawn(serverBin, ['serve', '--config', cfgPath], {
    stdio: 'inherit',
    detached: false,
  })
  const base = `http://127.0.0.1:${PORT}`
  await waitForHealth(base)

  // 4. Seed one agent with a recent metric so the fleet and detail pages render.
  const jar = new CookieJar()
  const login = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
  })
  if (!login.ok) throw new Error(`login failed: ${login.status}`)
  jar.absorb(login)
  const csrf = jar.get('sm_csrf')!

  const tokResp = await fetch(`${base}/api/v1/admin/enrollment-tokens`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf, Cookie: jar.header() },
    body: JSON.stringify({ ttl_seconds: 600 }),
  })
  const { token } = (await tokResp.json()) as { token: string }

  const pubKey = await genPubKeyB64()
  const enroll = await fetch(`${base}/v1/agent/enroll`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      token,
      public_key: pubKey,
      hostname: 'pw-web-host',
      os: 'linux',
      arch: 'amd64',
      agent_version: 'pw',
    }),
  })
  if (enroll.status !== 201) throw new Error(`enroll failed: ${enroll.status} ${await enroll.text()}`)
  const agent = (await enroll.json()) as { agent_id: string; credential: string }

  const batch = {
    protocol_version: 1,
    agent_id: agent.agent_id,
    timestamp: new Date().toISOString(),
    sequence: 1,
    cpu: { usage_percent: 37.5, core_count: 4 },
    memory: { total_bytes: 8589934592, used_bytes: 4294967296, available_bytes: 4294967296, usage_percent: 50 },
    load: { load1: 0.5, load5: 0.4, load15: 0.3 },
    uptime_seconds: 3600,
    process_count: 120,
    disks: [{ mount: '/', device: 'sda1', fs_type: 'ext4', total_bytes: 107374182400, used_bytes: 42949672960, free_bytes: 64424509440, usage_percent: 40 }],
    nics: [{ name: 'eth0', rx_bytes_total: 1000000, tx_bytes_total: 500000, rx_bytes_per_second: 2048, tx_bytes_per_second: 1024 }],
  }
  const ingest = await fetch(`${base}/v1/agent/metrics`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Agent ${agent.agent_id}:${agent.credential}`,
    },
    body: JSON.stringify(batch),
  })
  if (ingest.status !== 202) throw new Error(`ingest failed: ${ingest.status} ${await ingest.text()}`)

  // 5. Enable the public master switch. Read the current settings first (the
  // store lazily creates a valid default row), then PUT them back with only the
  // enable flag flipped. The PUT validator rejects an empty theme_color, so
  // carrying the current values through keeps every enum field valid.
  const ssResp = await fetch(`${base}/api/v1/admin/site-settings`, {
    headers: { Cookie: jar.header() },
  })
  if (!ssResp.ok) throw new Error(`get site-settings failed: ${ssResp.status} ${await ssResp.text()}`)
  const ss = (await ssResp.json()) as {
    public_page_enabled: boolean
    theme_color: string
    panel_style: string
    bg_type: string
    bg_url: string
    default_card_style: string
  }
  const ssSave = await fetch(`${base}/api/v1/admin/site-settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf, Cookie: jar.header() },
    body: JSON.stringify({ ...ss, public_page_enabled: true }),
  })
  if (ssSave.status !== 200) throw new Error(`enable public page failed: ${ssSave.status} ${await ssSave.text()}`)

  // 6. Publish the agent's public profile (GET first to confirm the shape).
  const profGet = await fetch(`${base}/api/v1/admin/agents/${agent.agent_id}/profile`, {
    headers: { Cookie: jar.header() },
  })
  if (!profGet.ok) throw new Error(`get profile failed: ${profGet.status} ${await profGet.text()}`)
  const profSave = await fetch(`${base}/api/v1/admin/agents/${agent.agent_id}/profile`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf, Cookie: jar.header() },
    body: JSON.stringify({
      alias: '美国1',
      region_code: 'US',
      public_enabled: true,
      traffic_limit_bytes: 0,
      traffic_meter: 'total',
      sort_weight: 10,
    }),
  })
  if (profSave.status !== 200) throw new Error(`publish profile failed: ${profSave.status} ${await profSave.text()}`)

  // 7. Add a probe target so the public detail page renders a latency section.
  const probe = await fetch(`${base}/api/v1/admin/agents/${agent.agent_id}/probe-targets`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf, Cookie: jar.header() },
    body: JSON.stringify({ label: 'cf', address: '1.1.1.1:443' }),
  })
  if (probe.status !== 201) throw new Error(`add probe target failed: ${probe.status} ${await probe.text()}`)

  // 8. Derive the public_id (stable, GET reflects the just-published profile) for deep-link specs.
  const pidResp = await fetch(`${base}/api/v1/admin/agents/${agent.agent_id}/profile`, {
    headers: { Cookie: jar.header() },
  })
  if (!pidResp.ok) throw new Error(`get public_id failed: ${pidResp.status} ${await pidResp.text()}`)
  const { public_id: publicID } = (await pidResp.json()) as { public_id: string }
  if (!publicID) throw new Error('public_id missing from profile response')

  // Persist handles for tests and teardown.
  process.env.SM_E2E_BASE = base
  process.env.SM_E2E_PASSWORD = password
  process.env.SM_E2E_AGENT_ID = agent.agent_id
  process.env.SM_E2E_PUBLIC_ID = publicID
  ;(globalThis as Record<string, unknown>).__SM_PW = { child, workDir, serverBin }
}

function run(cmd: string, args: string[], cwd: string) {
  const res = spawnSync(cmd, args, { cwd, encoding: 'utf-8' })
  if (res.status !== 0) {
    throw new Error(`${cmd} ${args.join(' ')} failed: ${res.stderr || res.stdout}`)
  }
}

async function waitForHealth(base: string) {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${base}/healthz`)
      if (r.ok) return
    } catch {
      // server not up yet
    }
    await new Promise((res) => setTimeout(res, 250))
  }
  throw new Error('server did not become healthy')
}

// Minimal cookie jar for the setup fetches (Node fetch has no jar).
class CookieJar {
  private cookies = new Map<string, string>()
  absorb(resp: Response) {
    const raw = resp.headers.getSetCookie?.() ?? []
    for (const line of raw) {
      const [pair] = line.split(';')
      const idx = pair.indexOf('=')
      if (idx > 0) this.cookies.set(pair.slice(0, idx).trim(), pair.slice(idx + 1).trim())
    }
  }
  get(name: string) {
    return this.cookies.get(name)
  }
  header() {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ')
  }
}

export { rmSync }
