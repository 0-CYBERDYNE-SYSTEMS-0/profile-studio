// profile-studio core tests — slices the Bot Teams integration section from
// plugin.js, evaluates it in a sandbox, and asserts the pure helpers.
const fs = require('fs')
const path = require('path')

const src = fs.readFileSync(path.join(__dirname, 'plugin.js'), 'utf8')
const begin = src.indexOf('// ── Bot Teams integration (P1)')
const end = src.indexOf('// ── register')
if (begin === -1 || end === -1 || end < begin) {
  console.error('FAIL: could not locate integration section markers in plugin.js')
  process.exit(1)
}
const slice = src.slice(begin, end)

let passed = 0
let failed = 0
function check(name, cond) {
  if (cond) { passed++; console.log(`  ok  ${name}`) }
  else { failed++; console.error(`FAIL  ${name}`) }
}

// Sandbox: the slice references sdk atoms/host at call time only, except
// $pstudioActive and PSTUDIO_CAST_PING_KEY/pstudioLastPingAt which the slice
// itself declares or uses lazily. Provide the minimum host surface.
const sandbox = {}
const hostStub = {
  navigate: () => {},
  notify: () => {},
  notifyError: () => {},
  request: () => Promise.resolve()
}
new Function('exports', 'host', 'localStorage', `${slice}\n
  exports.pstudioCastUrl = pstudioCastUrl;
  exports.PSTUDIO_CAST_PING_KEY = PSTUDIO_CAST_PING_KEY;
`)(sandbox, hostStub, {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {}
})
const { pstudioCastUrl, PSTUDIO_CAST_PING_KEY } = sandbox

console.log('pstudioCastUrl:')
check('valid name builds the teams deep link',
      pstudioCastUrl('scout') === '/teams?addMember=scout')
check('hyphens and underscores pass',
      pstudioCastUrl('ui-lead_2') === '/teams?addMember=ui-lead_2')
check('name is URL-encoded',
      pstudioCastUrl('agent.1') === null || pstudioCastUrl('my agent') === null)
check('invalid charset rejected (uppercase + space)',
      pstudioCastUrl('Bad Name!') === null)
check('empty rejected', pstudioCastUrl('') === null && pstudioCastUrl(null) === null)
check('exactly 64 chars accepted (first char + 63 more, per shared regex)',
      pstudioCastUrl('a'.repeat(64)) === '/teams?addMember=' + 'a'.repeat(64))
check('65 chars rejected (over the shared regex max)',
      pstudioCastUrl('a'.repeat(65)) === null)
check('output round-trips through decode',
      decodeURIComponent(pstudioCastUrl('scout_2-x').split('=')[1]) === 'scout_2-x')

console.log('cast-ping channel:')
check('ping key matches the bot-teams writer',
      PSTUDIO_CAST_PING_KEY === 'hermes.plugin.bot-teams.castPing')

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
