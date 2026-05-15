import test from 'node:test'
import assert from 'node:assert/strict'
import { PiAcpSession } from '../../src/acp/session.js'
import { FakeAgentSideConnection, FakePiRpcProcess, asAgentConn } from '../helpers/fakes.js'

test('PiAcpSession: resolves pendingTurn as error when process exits mid-turn', async () => {
  const conn = new FakeAgentSideConnection()
  const proc = new FakePiRpcProcess()

  const session = new PiAcpSession({
    sessionId: 's1',
    cwd: process.cwd(),
    mcpServers: [],
    proc: proc as any,
    conn: asAgentConn(conn),
    fileCommands: []
  })

  const p = session.prompt('hello')

  // Simulate process crash before agent_end
  proc.simulateExit(1, null)

  const reason = await p
  assert.equal(reason, 'error')

  const updates = conn.updates.map(u => (u as any).update)
  const errorMsg = updates.find(
    (u: any) =>
      u?.sessionUpdate === 'agent_message_chunk' &&
      typeof u?.content?.text === 'string' &&
      u.content.text.includes('exited unexpectedly')
  )
  assert.ok(errorMsg, 'should emit an unexpected exit message')
})

test('PiAcpSession: resolves queued turns as error when process exits', async () => {
  const conn = new FakeAgentSideConnection()
  const proc = new FakePiRpcProcess()

  const session = new PiAcpSession({
    sessionId: 's1',
    cwd: process.cwd(),
    mcpServers: [],
    proc: proc as any,
    conn: asAgentConn(conn),
    fileCommands: []
  })

  const first = session.prompt('one')
  const second = session.prompt('two')

  proc.simulateExit(1, 'SIGKILL')

  const r1 = await first
  const r2 = await second

  assert.equal(r1, 'error')
  assert.equal(r2, 'error')
})

test('PiAcpSession: process exit after agent_end is a no-op', async () => {
  const conn = new FakeAgentSideConnection()
  const proc = new FakePiRpcProcess()

  const session = new PiAcpSession({
    sessionId: 's1',
    cwd: process.cwd(),
    mcpServers: [],
    proc: proc as any,
    conn: asAgentConn(conn),
    fileCommands: []
  })

  const p = session.prompt('hello')
  proc.emit({ type: 'agent_start' })
  proc.emit({ type: 'turn_end' })
  proc.emit({ type: 'agent_end' })

  const reason = await p
  assert.equal(reason, 'end_turn')

  const updateCount = conn.updates.length

  // Late exit should not cause additional updates or errors
  proc.simulateExit(0, null)

  // Give microtasks a chance to run
  await new Promise(r => setTimeout(r, 0))

  assert.equal(conn.updates.length, updateCount, 'no new updates after clean exit')
})
