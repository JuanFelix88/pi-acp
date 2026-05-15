import type { AgentSideConnection } from '@agentclientprotocol/sdk'
import type { PiRpcEvent } from '../../src/pi-rpc/process.js'

type SessionUpdateMsg = Parameters<AgentSideConnection['sessionUpdate']>[0]

export class FakeAgentSideConnection {
  readonly updates: SessionUpdateMsg[] = []
  private permissionHandler: ((params: any) => Promise<any>) | null = null

  async sessionUpdate(msg: SessionUpdateMsg): Promise<void> {
    this.updates.push(msg)
  }

  setPermissionHandler(handler: (params: any) => Promise<any>): void {
    this.permissionHandler = handler
  }

  async requestPermission(params: any): Promise<any> {
    if (this.permissionHandler) return this.permissionHandler(params)
    return { outcome: { outcome: 'cancelled' } }
  }
}

export class FakePiRpcProcess {
  private handlers: Array<(ev: PiRpcEvent) => void> = []
  private exitHandlers: Array<(info: import('../../src/pi-rpc/process.js').PiRpcExitInfo) => void> = []

  // spies
  readonly prompts: Array<{ message: string; attachments: unknown[] }> = []
  abortCount = 0
  readonly extensionUiResponses: Array<{ id: string; response: any }> = []

  onEvent(handler: (ev: PiRpcEvent) => void): () => void {
    this.handlers.push(handler)
    return () => {
      this.handlers = this.handlers.filter(h => h !== handler)
    }
  }

  onExit(handler: (info: import('../../src/pi-rpc/process.js').PiRpcExitInfo) => void): () => void {
    this.exitHandlers.push(handler)
    return () => {
      this.exitHandlers = this.exitHandlers.filter(h => h !== handler)
    }
  }

  emit(ev: PiRpcEvent) {
    for (const h of this.handlers) h(ev)
  }

  simulateExit(code: number | null = 1, signal: NodeJS.Signals | null = null) {
    for (const h of this.exitHandlers) h({ code, signal })
    this.exitHandlers = []
  }

  async prompt(message: string, attachments: unknown[] = []): Promise<void> {
    this.prompts.push({ message, attachments })
  }

  async abort(): Promise<void> {
    this.abortCount += 1
  }

  async getState(): Promise<any> {
    return {}
  }

  async getAvailableModels(): Promise<any> {
    return { models: [{ provider: 'test', id: 'model', name: 'model' }] }
  }

  async getMessages(): Promise<any> {
    return { messages: [] }
  }

  sendExtensionUiResponse(id: string, response: { confirmed?: boolean; value?: string; cancelled?: boolean }): void {
    this.extensionUiResponses.push({ id, response })
  }
}

export function asAgentConn(conn: FakeAgentSideConnection): AgentSideConnection {
  // We only implement the method(s) used by PiAcpSession in tests.
  return conn as unknown as AgentSideConnection
}
