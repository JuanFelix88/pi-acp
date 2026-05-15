import test from 'node:test'
import assert from 'node:assert/strict'
import { PiAcpSession } from '../../src/acp/session.js'
import { FakeAgentSideConnection, FakePiRpcProcess, asAgentConn } from '../helpers/fakes.js'

function createSession() {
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

  return { conn, proc, session }
}

test('extension_ui_request confirm: bridges to request_permission and maps "yes" to confirmed:true', async () => {
  const { conn, proc } = createSession()

  conn.setPermissionHandler(async (_params: any) => ({
    outcome: { outcome: 'selected', optionId: 'confirm-yes' }
  }))

  proc.emit({
    type: 'extension_ui_request',
    id: 'ui-1',
    method: 'confirm',
    title: 'Delete?',
    message: 'This cannot be undone'
  })

  await new Promise(r => setTimeout(r, 0))

  // Should have sent a pending tool_call + request_permission result + completed update
  const updates = conn.updates.map(u => u.update as any)
  assert.ok(updates.some(u => u.sessionUpdate === 'tool_call' && u.status === 'pending'))
  assert.ok(updates.some(u => u.sessionUpdate === 'tool_call_update' && u.status === 'completed'))

  // pi should have received confirmed: true
  assert.equal(proc.extensionUiResponses.length, 1)
  assert.deepEqual(proc.extensionUiResponses[0]!.response, { confirmed: true })
})

test('extension_ui_request confirm: maps "no" to confirmed:false', async () => {
  const { conn, proc } = createSession()

  conn.setPermissionHandler(async (_params: any) => ({
    outcome: { outcome: 'selected', optionId: 'confirm-no' }
  }))

  proc.emit({
    type: 'extension_ui_request',
    id: 'ui-2',
    method: 'confirm',
    title: 'Proceed?',
    message: 'Are you sure?'
  })

  await new Promise(r => setTimeout(r, 0))

  assert.equal(proc.extensionUiResponses.length, 1)
  assert.deepEqual(proc.extensionUiResponses[0]!.response, { confirmed: false })
})

test('extension_ui_request confirm: maps cancelled outcome to confirmed:false', async () => {
  const { conn, proc } = createSession()

  conn.setPermissionHandler(async (_params: any) => ({
    outcome: { outcome: 'cancelled' }
  }))

  proc.emit({
    type: 'extension_ui_request',
    id: 'ui-3',
    method: 'confirm',
    title: 'Proceed?',
    message: 'Sure?'
  })

  await new Promise(r => setTimeout(r, 0))

  assert.equal(proc.extensionUiResponses.length, 1)
  assert.deepEqual(proc.extensionUiResponses[0]!.response, { confirmed: false })
})

test('extension_ui_request select: bridges to request_permission and returns selected value', async () => {
  const { conn, proc } = createSession()

  conn.setPermissionHandler(async (_params: any) => ({
    outcome: { outcome: 'selected', optionId: 'select-1' }
  }))

  proc.emit({
    type: 'extension_ui_request',
    id: 'ui-4',
    method: 'select',
    title: 'Pick one:',
    options: ['Option A', 'Option B', 'Option C']
  })

  await new Promise(r => setTimeout(r, 0))

  assert.equal(proc.extensionUiResponses.length, 1)
  assert.deepEqual(proc.extensionUiResponses[0]!.response, { value: 'Option B' })
})

test('extension_ui_request select: cancelled returns cancelled:true', async () => {
  const { conn, proc } = createSession()

  conn.setPermissionHandler(async (_params: any) => ({
    outcome: { outcome: 'cancelled' }
  }))

  proc.emit({
    type: 'extension_ui_request',
    id: 'ui-5',
    method: 'select',
    title: 'Pick:',
    options: ['A', 'B']
  })

  await new Promise(r => setTimeout(r, 0))

  assert.equal(proc.extensionUiResponses.length, 1)
  assert.deepEqual(proc.extensionUiResponses[0]!.response, { cancelled: true })
})

test('extension_ui_request input: returns value when client provides _meta.inputValue', async () => {
  const { conn, proc } = createSession()

  conn.setPermissionHandler(async (_params: any) => ({
    outcome: {
      outcome: 'selected',
      optionId: 'input-provide',
      _meta: { inputValue: 'hello world' }
    }
  }))

  proc.emit({
    type: 'extension_ui_request',
    id: 'ui-6',
    method: 'input',
    title: 'Enter a value',
    placeholder: 'type something...'
  })

  await new Promise(r => setTimeout(r, 0))

  assert.equal(proc.extensionUiResponses.length, 1)
  assert.deepEqual(proc.extensionUiResponses[0]!.response, { value: 'hello world' })
})

test('extension_ui_request input: returns empty string when client selects provide without _meta', async () => {
  const { conn, proc } = createSession()

  conn.setPermissionHandler(async (_params: any) => ({
    outcome: { outcome: 'selected', optionId: 'input-provide' }
  }))

  proc.emit({
    type: 'extension_ui_request',
    id: 'ui-6b',
    method: 'input',
    title: 'Enter a value',
    placeholder: 'type something...'
  })

  await new Promise(r => setTimeout(r, 0))

  assert.equal(proc.extensionUiResponses.length, 1)
  assert.deepEqual(proc.extensionUiResponses[0]!.response, { value: '' })
})

test('extension_ui_request input: cancelled returns cancelled:true', async () => {
  const { conn, proc } = createSession()

  conn.setPermissionHandler(async (_params: any) => ({
    outcome: { outcome: 'cancelled' }
  }))

  proc.emit({
    type: 'extension_ui_request',
    id: 'ui-6c',
    method: 'input',
    title: 'Enter a value',
    placeholder: 'type something...'
  })

  await new Promise(r => setTimeout(r, 0))

  assert.equal(proc.extensionUiResponses.length, 1)
  assert.deepEqual(proc.extensionUiResponses[0]!.response, { cancelled: true })
})

test('extension_ui_request input: skip option returns cancelled:true', async () => {
  const { conn, proc } = createSession()

  conn.setPermissionHandler(async (_params: any) => ({
    outcome: { outcome: 'selected', optionId: 'input-skip' }
  }))

  proc.emit({
    type: 'extension_ui_request',
    id: 'ui-6d',
    method: 'input',
    title: 'Name?',
    placeholder: 'enter name'
  })

  await new Promise(r => setTimeout(r, 0))

  assert.equal(proc.extensionUiResponses.length, 1)
  assert.deepEqual(proc.extensionUiResponses[0]!.response, { cancelled: true })
})

test('extension_ui_request editor: auto-cancels (not supported by ACP)', async () => {
  const { conn, proc } = createSession()

  proc.emit({
    type: 'extension_ui_request',
    id: 'ui-7',
    method: 'editor',
    title: 'Edit some text',
    prefill: 'hello'
  })

  await new Promise(r => setTimeout(r, 0))

  assert.equal(proc.extensionUiResponses.length, 1)
  assert.deepEqual(proc.extensionUiResponses[0]!.response, { cancelled: true })
})

test('extension_ui_request notify: emits agent_message_chunk and does not block', async () => {
  const { conn, proc } = createSession()

  proc.emit({
    type: 'extension_ui_request',
    id: 'ui-8',
    method: 'notify',
    message: 'Command blocked by user',
    notifyType: 'warning'
  })

  await new Promise(r => setTimeout(r, 0))

  // Should emit a notification but NOT send any response to pi
  assert.equal(proc.extensionUiResponses.length, 0)

  const updates = conn.updates.map(u => u.update as any)
  const notification = updates.find(
    (u: any) => u.sessionUpdate === 'agent_message_chunk' && u.content?.text?.includes('Command blocked by user')
  )
  assert.ok(notification, 'should emit notification message')
})

test('extension_ui_request setStatus: silently ignored', async () => {
  const { conn, proc } = createSession()

  proc.emit({
    type: 'extension_ui_request',
    id: 'ui-9',
    method: 'setStatus',
    statusKey: 'my-ext',
    statusText: 'Processing...'
  })

  await new Promise(r => setTimeout(r, 0))

  assert.equal(proc.extensionUiResponses.length, 0)
  // No updates emitted
  assert.equal(conn.updates.length, 0)
})

test('extension_ui_request with no id: ignored', async () => {
  const { conn, proc } = createSession()

  proc.emit({
    type: 'extension_ui_request',
    method: 'confirm',
    title: 'Test?'
  })

  await new Promise(r => setTimeout(r, 0))

  assert.equal(proc.extensionUiResponses.length, 0)
})
