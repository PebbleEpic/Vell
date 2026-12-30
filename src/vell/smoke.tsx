import React from "react";
import {render} from "./ink-adapter.js";
import {Box,Text,useInput,useApp} from "./ink-adapter.js";
import {Divider} from "./ink-adapter.js";
import {ListItem} from "./ink-adapter.js";
function App(){const {exit}=useApp();useInput((input,key)=>{if(input==="q"||key.escape)exit();});return <Box flexDirection="column" borderStyle="round" paddingX={1}><Text bold>Vell · public renderer</Text><Divider width={40}/><ListItem isFocused description="Vell component">Model picker</ListItem><Text dimColor>q to exit</Text></Box>;}
const instance=await render(<App/>,{patchConsole:false,exitOnCtrlC:false});
await instance.waitUntilExit();
