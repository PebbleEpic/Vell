/** Vell's terminal theme tokens. No external theme code, configuration loading,
 * arbitrary escape sequences, or automatic provider changes. */
export type ThemeId="ember"|"fjord"|"iris"|"graphite";
export type ThemeTokens={
 canvas:string;rail:string;panel:string;selected:string;codeBg:string;fg:string;strong:string;sub:string;dim:string;
 line:string;accent:string;good:string;warn:string;bad:string;plus:string;minus:string;plusBg:string;minusBg:string;
 link:string;code:string;keyword:string;string:string;number:string;comment:string;function:string;logoDark:string;logoLight:string;
};
type Definition={label:string;description:string;colors:Readonly<ThemeTokens>};
export const themes:Readonly<Record<ThemeId,Definition>>=Object.freeze({
 ember:{label:"Ember",description:"Ink blue · warm copper · ice blue",colors:Object.freeze({
  canvas:"#111923",rail:"#172230",panel:"#202D3C",selected:"#2E3C4E",codeBg:"#101925",fg:"#D5DEEA",strong:"#F4EEE6",sub:"#AABACC",dim:"#8598AD",
  line:"#34485B",accent:"#F0B779",good:"#8FD5A8",warn:"#EDC487",bad:"#F0A19A",plus:"#8FD5A8",minus:"#F0A19A",plusBg:"#1C342D",minusBg:"#3C292E",
  link:"#91C6F3",code:"#D8E3F0",keyword:"#C6A4F2",string:"#B9D89A",number:"#F4BB83",comment:"#91A4B9",function:"#8DCAEC",logoDark:"#AD7953",logoLight:"#F5CB92"
 })},
 fjord:{label:"Fjord",description:"Midnight navy · sea glass · blue",colors:Object.freeze({
  canvas:"#0C1921",rail:"#122731",panel:"#1A303A",selected:"#26434C",codeBg:"#10202A",fg:"#D2E4E6",strong:"#F0F7F4",sub:"#A4C5CB",dim:"#82A6AE",
  line:"#36535D",accent:"#7DE4CF",good:"#9AD8A6",warn:"#EBC787",bad:"#F4A4A7",plus:"#9AD8A6",minus:"#F4A4A7",plusBg:"#1E3833",minusBg:"#3C2934",
  link:"#91C8FD",code:"#D6E8E9",keyword:"#B7B4FD",string:"#B9DA9B",number:"#F4BE80",comment:"#8AAEB4",function:"#89D7F2",logoDark:"#398F92",logoLight:"#9BE8DC"
 })},
 iris:{label:"Iris",description:"Aubergine · lavender · peach",colors:Object.freeze({
  canvas:"#191727",rail:"#241F35",panel:"#302A43",selected:"#443B5D",codeBg:"#211D31",fg:"#E1DDF0",strong:"#FAF1FB",sub:"#BFB7D9",dim:"#A096BC",
  line:"#4D4266",accent:"#D0B6FF",good:"#9DDDB5",warn:"#F5C699",bad:"#F5A1B1",plus:"#9DDDB5",minus:"#F5A1B1",plusBg:"#243B37",minusBg:"#442A41",
  link:"#A3C9FA",code:"#E4DEF7",keyword:"#C9AFFB",string:"#B5DFB0",number:"#F5C399",comment:"#ADA3C8",function:"#9CD6F4",logoDark:"#8068B0",logoLight:"#DBCBFF"
 })},
 graphite:{label:"Graphite",description:"Neutral charcoal · silver · soft white",colors:Object.freeze({
  canvas:"#141516",rail:"#191A1C",panel:"#252629",selected:"#3A3B3E",codeBg:"#1F2022",fg:"#BFC1C7",strong:"#F1F1F3",sub:"#A5A5A7",dim:"#A0A0A2",
  line:"#4C4D50",accent:"#E2E2E4",good:"#C1D5C8",warn:"#D5C3A4",bad:"#E4AAA8",plus:"#A5D1A9",minus:"#E2A9AC",plusBg:"#263129",minusBg:"#33272A",
  link:"#D0D4DA",code:"#E1E2E6",keyword:"#E1E2E6",string:"#D1D4D8",number:"#F1F1F3",comment:"#A0A0A2",function:"#D0D4DA",logoDark:"#B2B6C1",logoLight:"#F0F1F3"
 })}
});
export function validTheme(id:unknown):id is ThemeId{return typeof id==="string"&&Object.hasOwn(themes,id);}
export function initialTheme(env:unknown,saved:unknown):ThemeId{return validTheme(env)?env:validTheme(saved)?saved:"ember";}
/** One process-wide active theme for the single Ink console. Only the explicit
 * local appearance choice mutates this object. Root remounts presentation
 * children after a selection; conversation state remains outside that key. */
export const T:ThemeTokens={...themes.ember.colors};
export function activateTheme(id:ThemeId){if(!validTheme(id))throw Error("Unknown Vell theme");Object.assign(T,themes[id].colors);}
export const themeList=Object.entries(themes).map(([id,t])=>({id:id as ThemeId,label:t.label,description:t.description}));
