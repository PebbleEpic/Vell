import React from "react";
import {Box,Text} from "ink";
import {sessionSidebarRows,type RailTone,type SessionSidebarProps} from "./session-sidebar-model.js";
export type {SessionSidebarProps} from "./session-sidebar-model.js";

// One quiet gutter, not a second dashboard. Keep caution semantic under
// NO_COLOR as well: a numeric utilization is still visible in the row itself.
const colors:Record<RailTone,string>={
  heading:"#a7a8ad",title:"#f1f1f3",body:"#c3c4c9",muted:"#97989e",warning:"#d5c3a4",space:"#97989e",
};

export function SessionSidebar(props:SessionSidebarProps){
  const rows=sessionSidebarRows(props);
  if(!rows.length)return null;
  return <Box width={Math.min(400,Math.floor(props.width))} height={Math.min(160,Math.floor(props.height))}
    flexDirection="column" flexGrow={0} flexShrink={0} overflow="hidden"
    borderStyle="single" borderTop={false} borderRight={false} borderBottom={false}
    borderColor="#38393c" paddingLeft={2} paddingRight={1}>
    {rows.map(row=>row.tone==="space"?<Box key={row.key} height={1} flexShrink={0}/>:
      <Text key={row.key} color={colors[row.tone]} bold={row.tone==="title"||row.tone==="heading"}
        wrap="truncate-end">{row.text}</Text>)}
  </Box>;
}
