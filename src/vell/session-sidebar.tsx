import React from "react";
import {Box,Text} from "ink";
import {sessionSidebarRows,type RailTone,type SessionSidebarProps} from "./session-sidebar-model.js";
import {T} from "./theme.js";
export type {SessionSidebarProps} from "./session-sidebar-model.js";

// One quiet gutter, not a second dashboard. Keep caution semantic under
// NO_COLOR as well: a numeric utilization is still visible in the row itself.

export function SessionSidebar(props:SessionSidebarProps){
  const rows=sessionSidebarRows(props);
  const colors:Record<RailTone,string>={heading:T.accent,title:T.strong,body:T.fg,muted:T.dim,warning:T.warn,space:T.dim};
  if(!rows.length)return null;
  return <Box width={Math.min(400,Math.floor(props.width))} height={Math.min(160,Math.floor(props.height))}
    flexDirection="column" flexGrow={0} flexShrink={0} overflow="hidden"
    borderStyle="single" borderTop={false} borderRight={false} borderBottom={false}
    borderColor={T.line} backgroundColor={T.rail} paddingLeft={2} paddingRight={1}>
    {rows.map(row=>row.tone==="space"?<Box key={row.key} height={1} flexShrink={0}/>:
      <Text key={row.key} color={colors[row.tone]} bold={row.tone==="title"||row.tone==="heading"}
        wrap="truncate-end">{row.text}</Text>)}
  </Box>;
}
