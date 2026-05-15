import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { NewSessionRequest } from '@agentclientprotocol/sdk'
import { PiAcpAgent } from '../../src/acp/agent.js'
import { FakeAgentSideConnection, asAgentConn } from '../helpers/fakes.js'

interface TestSession {
  sessionId: string
  cwd: string
  proc: {
    getAvailableModels(): Promise<{ models: Array<{ provider: string; id: string; name: string }> }>
    getState(): Promise<{ thinkingLevel: string; model: { provider: string; id: string } }>
  }
  setStartupInfo(text: string): void
  sendStartupInfoIfPending(): void
}

class FakeSessions {
  public constructor(private readonly session: TestSession) {}

  public async create(params: unknown): Promise<TestSession> {
    assert.equal((params as { cwd?: unknown }).cwd, this.session.cwd)
    return this.session
  }
}

function makeTempDir(t: TestContext, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function setEnv(t: TestContext, key: string, value: string): void {
  const previous = process.env[key]
  process.env[key] = value
  t.after(() => {
    if (previous == null) delete process.env[key]
    else process.env[key] = previous
  })
}

async function startSession(session: TestSession, request: NewSessionRequest): ReturnType<PiAcpAgent['newSession']> {
  const conn = new FakeAgentSideConnection()
  const agent = new PiAcpAgent(asAgentConn(conn), {})
  const testAgent = agent as unknown as { sessions: FakeSessions }
  testAgent.sessions = new FakeSessions(session)
  return agent.newSession(request)
}

function makeSession(cwd = process.cwd()): TestSession {
  return {
    sessionId: 's1',
    cwd,
    proc: {
      async getAvailableModels() {
        return { models: [{ provider: 'test', id: 'model', name: 'model' }] }
      },
      async getState() {
        return {
          thinkingLevel: 'medium',
          model: { provider: 'test', id: 'model' }
        }
      }
    },
    setStartupInfo(_text: string) {
      // noop
    },
    sendStartupInfoIfPending() {
      // noop
    }
  }
}

test('PiAcpAgent: quietStartup=true suppresses the welcome startup info', async t => {
  const agentDir = makeTempDir(t, 'pi-acp-quietstartup-')
  writeFileSync(join(agentDir, 'settings.json'), JSON.stringify({ quietStartup: true }, null, 2), 'utf-8')
  setEnv(t, 'PI_CODING_AGENT_DIR', agentDir)
  setEnv(t, 'PI_ACP_DISABLE_UPDATE_CHECK', 'true')

  let setStartupInfoCalled = false
  const session: TestSession = {
    ...makeSession(),
    setStartupInfo(_text: string) {
      setStartupInfoCalled = true
    },
    sendStartupInfoIfPending() {
      // noop
    }
  }

  const request = { cwd: process.cwd(), mcpServers: [] } satisfies NewSessionRequest
  const response = await startSession(session, request)

  assert.equal(response?._meta?.piAcp?.startupInfo ?? null, null)
  assert.equal(setStartupInfoCalled, false)
})

test('PiAcpAgent: startup info uses compact welcome summary', async t => {
  const cwd = makeTempDir(t, 'pi-acp-startup-cwd-')
  const agentDir = makeTempDir(t, 'pi-acp-startup-agent-')
  mkdirSync(join(agentDir, 'extensions'))
  writeFileSync(join(cwd, 'AGENTS.md'), '# Agent instructions\n', 'utf-8')
  writeFileSync(join(agentDir, 'extensions', 'a.ts'), '', 'utf-8')
  writeFileSync(join(agentDir, 'extensions', 'b.js'), '', 'utf-8')
  writeFileSync(join(agentDir, 'extensions', 'ignored.txt'), '', 'utf-8')
  writeFileSync(join(agentDir, 'extensions', 'ignored.md'), '', 'utf-8')
  writeFileSync(join(agentDir, 'settings.json'), JSON.stringify({ packages: ['npm:@example/pi-extension'] }), 'utf-8')
  setEnv(t, 'PI_CODING_AGENT_DIR', agentDir)
  setEnv(t, 'PI_ACP_DISABLE_UPDATE_CHECK', 'true')

  const request = { cwd, mcpServers: [] } satisfies NewSessionRequest
  const response = await startSession(makeSession(cwd), request)
  const startupInfo = response?._meta?.piAcp?.startupInfo ?? null

  assert.equal(startupInfo, 'Welcome to PI!\n\n- 3 extensions loaded\n- AGENTS.md loaded\n')
})
