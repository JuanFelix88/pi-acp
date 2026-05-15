import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { PiRpcProcess } from '../../src/pi-rpc/process.js'

type FakeChild = EventEmitter & {
  stdout: PassThrough
  stderr: PassThrough
  stdin: PassThrough
}

test('PiRpcProcess: reports captured stderr after the subprocess has exited', async () => {
  const child = new EventEmitter() as FakeChild

  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.stdin = new PassThrough()

  const proc = new (PiRpcProcess as unknown as new (child: FakeChild) => PiRpcProcess)(child)

  child.stderr.write('Failed to load extension "new.ts"\n')
  child.emit('exit', 1, null)

  await assert.rejects(proc.getState(), /Failed to load extension "new\.ts"/)
})
