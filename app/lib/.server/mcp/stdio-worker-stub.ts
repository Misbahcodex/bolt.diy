class StdioWorkerStubTransport {
  constructor(_config?: unknown) {
    throw new Error('stdio MCP is not supported on Cloudflare Workers');
  }
}

export { StdioWorkerStubTransport as Experimental_StdioMCPTransport };
