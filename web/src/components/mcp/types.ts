export type McpEndpointType = 'server' | 'aggregation';

/** MCP 端点选择契约：server 用于外部/内置 MCP，aggregation 用于 MCP 聚合。 */
export interface McpEndpointRef {
  type: McpEndpointType;
  id: number;
  name: string;
}

/** 以下弹窗由 mcp-servers workstream 实现，MCP 聚合页只读引用。 */
export interface McpDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  endpoint: McpEndpointRef;
}

export type McpExportDialogProps = McpDialogProps;
