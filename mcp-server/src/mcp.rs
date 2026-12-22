//! The MCP side: what the client can see and call.

use anyhow::{Context, Result};
use rmcp::model::{
    CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock, ErrorData,
    Implementation, ListToolsResult, PaginatedRequestParams, ServerCapabilities, ServerConfig,
    Tool,
};
use rmcp::service::RequestContext;
use rmcp::{RoleServer, ServerHandler};

/// The tool catalog: an array of MCP tool definitions.
const TOOLS_JSON: &str = include_str!("../../tools.json");

const NOT_CONNECTED: &str =
    "Bitburner isn't connected. Open the game and run `mcp/mcp.js`, then try again.";

pub(crate) struct McpServer {
    tools: Vec<Tool>,
}

impl McpServer {
    pub(crate) fn new() -> Result<Self> {
        let tools = serde_json::from_str(TOOLS_JSON).context("parsing tools.json")?;
        Ok(Self { tools })
    }
}

impl ServerHandler for McpServer {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build()).with_server_info(
            Implementation::new(env!("CARGO_PKG_NAME"), env!("CARGO_PKG_VERSION")),
        )
    }

    async fn list_tools(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        Ok(ListToolsResult::with_all_items(self.tools.clone()))
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        _context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        if !self.tools.iter().any(|tool| tool.name == request.name) {
            return Err(ErrorData::invalid_params(
                format!("Unknown tool: {}", request.name),
                None,
            ));
        }
        // A tool error rather than a protocol error, so the client shows the
        // text to the user.
        Ok(CallToolResult::error(vec![ContentBlock::text(NOT_CONNECTED)]).into())
    }
}
